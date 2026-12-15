import { useCallback, useEffect, useRef, useState } from "react";
import Player from "./Player.jsx";
import { HtmlStreamDecoder, readEventStream } from "./generationStream.js";

async function request(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.detail || `Request failed (${response.status})`);
  return body;
}

export default function App() {
  const [sessions, setSessions] = useState([]);
  const [session, setSession] = useState(null);
  const [file, setFile] = useState(null);
  const [skills, setSkills] = useState([]);
  const [style, setStyle] = useState("");
  const [initialPrompt, setInitialPrompt] = useState("");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mainPlaying, setMainPlaying] = useState(false);
  const [answerPlaying, setAnswerPlaying] = useState(false);
  const [answerIndex, setAnswerIndex] = useState(null);
  const [generationStatus, setGenerationStatus] = useState("");
  const [liveHtml, setLiveHtml] = useState([]);
  const mainPlayer = useRef(null);
  const answerPlayer = useRef(null);
  const pendingHtml = useRef([]);
  const pendingFrame = useRef(null);
  const refresh = useCallback(async () => setSessions(await request("/api/sessions")), []);

  useEffect(() => {
    refresh().catch((err) => setError(err.message));
    request("/api/skills").then(setSkills).catch((err) => setError(`Could not load animation skills: ${err.message}`));
  }, [refresh]);

  async function run(action) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (err) {
      setError(err.message);
      setGenerationStatus((status) => status.startsWith("Uploading") ? "Upload failed." : status);
      try { await refresh(); } catch { /* The original error remains visible. */ }
    } finally { setBusy(false); }
  }

  function selectSession(item) {
    resetProgress();
    setGenerationStatus("");
    setMainPlaying(false);
    setAnswerPlaying(false);
    setAnswerIndex(null);
    setQuestion("");
    setSession(item);
  }

  function flushHtml() {
    if (pendingFrame.current !== null) cancelAnimationFrame(pendingFrame.current);
    pendingFrame.current = null;
    const updates = pendingHtml.current;
    pendingHtml.current = [];
    if (updates.length) {
      setLiveHtml((previous) => {
        const next = [...previous];
        for (const { scene, text } of updates) next[scene] = (next[scene] || "") + text;
        return next;
      });
    }
  }

  function resetProgress() {
    if (pendingFrame.current !== null) cancelAnimationFrame(pendingFrame.current);
    pendingFrame.current = null;
    pendingHtml.current = [];
    setLiveHtml([]);
  }

  async function streamGeneration(current, payload) {
    const parser = new HtmlStreamDecoder();
    let completed = null;
    setGenerationStatus("Waiting for Savant...");
    try {
      const response = await fetch(`/api/sessions/${current.id}/generate/stream`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.detail || `Request failed (${response.status})`);
      }
      await readEventStream(response, (event) => {
        if (event.type === "status") {
          const stages = {
            processing: "Savant is processing the document...",
            waiting: "Waiting for Savant...",
            reasoning: "Savant is reasoning...",
            saving: "Saving the completed explanation...",
          };
          if (stages[event.stage]) setGenerationStatus(stages[event.stage]);
        } else if (event.type === "delta") {
          setGenerationStatus("Savant is generating the explanation...");
          pendingHtml.current.push(...parser.push(event.text));
          if (pendingHtml.current.length && pendingFrame.current === null) {
            pendingFrame.current = requestAnimationFrame(flushHtml);
          }
        } else if (event.type === "complete") {
          completed = event.session;
        } else if (event.type === "error") {
          throw new Error(event.message);
        }
      });
      if (!completed) throw new Error("The generation stream ended before completion");
      setGenerationStatus("Generation complete.");
      return completed;
    } catch (error) {
      let latest;
      try {
        latest = await request(`/api/sessions/${current.id}`);
      } catch (reconcileError) {
        throw new Error(`${error.message}. Could not check whether the response was saved: ${reconcileError.message}`);
      }
      if (latest.turns.length > current.turns.length) {
        const newTurns = latest.turns.slice(current.turns.length);
        if (newTurns.length !== 1 || newTurns[0].question !== (payload.question ?? null)) {
          throw new Error("The session changed while checking the result. Refresh before retrying.");
        }
        setGenerationStatus("Generation complete.");
        return latest;
      }
      setGenerationStatus("Generation stopped. Partial code is shown below.");
      throw new Error(`${error.message}. You can retry; another request may incur a charge.`);
    } finally {
      flushHtml();
    }
  }

  async function create(event) {
    event.preventDefault();
    if (!file) return;
    resetProgress();
    setGenerationStatus("Uploading the document...");
    await run(async () => {
      const data = new FormData();
      data.append("file", file);
      data.append("style", style);
      data.append("initial_prompt", initialPrompt);
      const created = await request("/api/sessions?defer_processing=true", { method: "POST", body: data });
      selectSession(created);
      await refresh();
      const generated = await streamGeneration(created, {});
      setSession(generated);
      await refresh();
      setMainPlaying(true);
    });
  }

  async function generateInitial() {
    resetProgress();
    setGenerationStatus("Waiting for Savant...");
    await run(async () => {
      const generated = await streamGeneration(session, {});
      setSession(generated);
      await refresh();
      setMainPlaying(true);
    });
  }

  async function ask(event) {
    event.preventDefault();
    if (!question.trim()) return;
    const position = (answerIndex === null ? mainPlayer : answerPlayer).current?.pause();
    setMainPlaying(false);
    setAnswerPlaying(false);
    resetProgress();
    setGenerationStatus("Waiting for Savant...");
    await run(async () => {
      const updated = await streamGeneration(session, {
        question: question.trim(), ...(position && { turn_index: answerIndex ?? 0, ...position }),
      });
      setSession(updated);
      setQuestion("");
      setAnswerIndex(updated.turns.length - 1);
      await refresh();
      setAnswerPlaying(true);
    });
  }

  async function remove() {
    if (!window.confirm("Delete this session and its uploaded file from Savant?")) return;
    await run(async () => {
      setMainPlaying(false);
      setAnswerPlaying(false);
      await request(`/api/sessions/${session.id}`, { method: "DELETE" });
      selectSession(null);
      await refresh();
    });
  }

  const mainTurn = session?.turns?.[0];
  return (
    <main>
      <header><p className="eyebrow">SAVANT DOCUMENT EXPLORER</p><h1>See the story in your documents.</h1>
        <p>Turn a document into a visual explanation. Pause and ask a question whenever you like.</p></header>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="layout">
        <aside>
          <form onSubmit={create} className="card">
            <h2>New explainer</h2>
            <label>Document or image<input required type="file" accept=".pdf,.doc,.docx,.txt,.md,.csv,.tsv,.json,.jsonl,.xml,.png,.jpg,.jpeg,.webp" onChange={(event) => setFile(event.target.files[0])} /></label>
            <label>Animation skill<select value={style} onChange={(event) => setStyle(event.target.value)}><option value="">Select a skill</option>{skills.map((skill) => <option key={skill.id} value={skill.id}>{skill.label}</option>)}</select></label>
            <label>Additional instructions (optional)<textarea value={initialPrompt} onChange={(event) => setInitialPrompt(event.target.value)} maxLength={4000} placeholder="What should the explainer focus on?" /></label>
            <button disabled={busy || !file || !style}>Create explainer</button>
            <p className="hint">Documents up to 50 MiB; images up to 10 MiB. Files are sent to Savant.</p>
          </form>
          <div className="card"><h2>Saved sessions</h2>
            {sessions.length === 0 && <p className="hint">Your sessions appear here.</p>}
            {sessions.map((item) => <button key={item.id} disabled={busy} className={`session ${session?.id === item.id ? "selected" : ""}`} onClick={() => selectSession(item)}>{item.filename}<small>{item.status}</small></button>)}
          </div>
        </aside>
        <div className="content">
          {!session && <div className="empty"><span>✦</span><h2>Start with a document</h2><p>Upload a file and choose a style to create your first explainer.</p></div>}
          {session && <div key={session.id}>
            <div className="session-head"><div><p className="eyebrow">CURRENT DOCUMENT</p><h2>{session.filename}</h2></div><button className="danger" onClick={remove} disabled={busy}>Delete session</button></div>
            {session.status === "deleting" && <div className="error">Remote deletion is pending. Select Delete session to retry.</div>}
            {!mainTurn && session.status !== "deleting" && <div className="card"><p>No explainer has been generated yet.</p><button disabled={busy} onClick={generateInitial}>Generate explainer</button></div>}
            {mainTurn && <>
              <div hidden={answerIndex !== null}><Player ref={mainPlayer} key={`${session.id}-main`} sessionId={session.id} turnIndex={0} turn={mainTurn} playing={mainPlaying} setPlaying={setMainPlaying} label="Main explainer" /></div>
              {answerIndex !== null && <><Player ref={answerPlayer} key={`${session.id}-answer-${answerIndex}`} sessionId={session.id} turnIndex={answerIndex} turn={session.turns[answerIndex]} playing={answerPlaying} setPlaying={setAnswerPlaying} label="Animated answer" /><button className="secondary return" onClick={() => { setAnswerPlaying(false); setAnswerIndex(null); }}>Return to explainer</button></>}
              <form className="card question" onSubmit={ask}><label htmlFor="question">Ask about this document</label><div><input id="question" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="What would you like to understand?" maxLength={4000} /><button disabled={busy || !question.trim() || session.status === "deleting"}>Ask Savant</button></div><p className="hint">Asking pauses the current explanation and narration.</p></form>
              {session.turns.length > 1 && <div className="card history"><h2>Questions</h2>{session.turns.slice(1).map((turn, i) => <button key={i} disabled={busy} className="session" onClick={() => { setMainPlaying(false); setAnswerPlaying(false); setAnswerIndex(i + 1); }}>{turn.question}</button>)}</div>}
            </>}
          </div>}
          {generationStatus && <p role="status" className="status">{generationStatus}</p>}
          {liveHtml.length > 0 && <section className="card">
            <h2>Generated HTML</h2>
            {liveHtml.map((html, index) => html != null && <div key={index}>
              <p>Scene {index + 1}</p><pre className="stream-code"><code>{html}</code></pre>
            </div>)}
          </section>}
        </div>
      </div>
    </main>
  );
}
