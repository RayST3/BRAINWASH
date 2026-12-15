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
  const [selectedChapter, setSelectedChapter] = useState(null);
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
    setSelectedChapter(null);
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

  async function streamGeneration(current, payload, outline = false) {
    const parser = new HtmlStreamDecoder();
    let completed = null;
    setGenerationStatus(outline ? "Preparing the chapter outline..." : "Waiting for Savant...");
    try {
      const endpoint = outline ? "chapters" : "generate";
      const response = await fetch(`/api/sessions/${current.id}/${endpoint}/stream`, {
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
            waiting: outline ? "Waiting for Savant to outline the material..." : "Waiting for Savant...",
            reasoning: "Savant is reasoning...",
            saving: outline ? "Saving the chapter outline..." : "Saving the completed explanation...",
          };
          if (stages[event.stage]) setGenerationStatus(stages[event.stage]);
        } else if (event.type === "delta") {
          setGenerationStatus(outline ? "Savant is dividing the material into chapters..." : "Savant is generating the explanation...");
          if (!outline) pendingHtml.current.push(...parser.push(event.text));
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
      setGenerationStatus(outline ? "Chapter outline complete. Select a chapter to generate its animation." : "Generation complete.");
      return completed;
    } catch (error) {
      let latest;
      try {
        latest = await request(`/api/sessions/${current.id}`);
      } catch (reconcileError) {
        throw new Error(`${error.message}. Could not check whether the response was saved: ${reconcileError.message}`);
      }
      if (outline && latest.chapters && !current.chapters) {
        setGenerationStatus("Chapter outline complete. Select a chapter to generate its animation.");
        return latest;
      }
      if (!outline && latest.turns.length > current.turns.length) {
        const newTurns = latest.turns.slice(current.turns.length);
        if (newTurns.length !== 1 || newTurns[0].question !== (payload.question ?? null)
          || (payload.chapter_index != null && newTurns[0].chapter_index !== payload.chapter_index)) {
          throw new Error("The session changed while checking the result. Refresh before retrying.");
        }
        setGenerationStatus("Generation complete.");
        return latest;
      }
      setGenerationStatus(outline ? "Chapter outlining stopped." : "Generation stopped. Partial code is shown below.");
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
      const outlined = await streamGeneration(created, {}, true);
      setSession(outlined);
      await refresh();
    });
  }

  async function outlineChapters() {
    resetProgress();
    setGenerationStatus("Waiting for Savant...");
    await run(async () => {
      const outlined = await streamGeneration(session, {}, true);
      setSession(outlined);
      await refresh();
    });
  }

  async function selectChapter(index) {
    setMainPlaying(false);
    setAnswerPlaying(false);
    setAnswerIndex(null);
    setQuestion("");
    setSelectedChapter(index);
    resetProgress();
    setGenerationStatus("");
    if (session.turns.some((turn) => turn.question === null && turn.chapter_index === index)) return;
    await run(async () => {
      const generated = await streamGeneration(session, { chapter_index: index });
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
        question: question.trim(), ...(position && { turn_index: answerIndex ?? mainTurnIndex, ...position }),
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

  const mainTurnIndex = session?.chapters
    ? session.turns.findIndex((turn) => turn.question === null && turn.chapter_index === selectedChapter)
    : 0;
  const mainTurn = session?.turns?.[mainTurnIndex];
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
            {!session.chapters && !session.turns.length && session.status !== "deleting" && <div className="card"><p>No chapter outline has been generated yet.</p><button disabled={busy} onClick={outlineChapters}>Create chapter outline</button></div>}
            {session.chapters && <div className="card chapters"><h2>Chapters</h2>
              {session.chapters.map((chapter, index) => <button key={index} disabled={busy} className={`session ${selectedChapter === index ? "selected" : ""}`} onClick={() => selectChapter(index)}>
                {index + 1}. {chapter.title}<small>{session.turns.some((turn) => turn.question === null && turn.chapter_index === index) ? "Ready to play" : "Select to generate"}</small>
              </button>)}
            </div>}
            {mainTurn && <>
              <div hidden={answerIndex !== null}><Player ref={mainPlayer} key={`${session.id}-main-${mainTurnIndex}`} sessionId={session.id} turnIndex={mainTurnIndex} turn={mainTurn} playing={mainPlaying} setPlaying={setMainPlaying} label={session.chapters ? "Chapter explainer" : "Main explainer"} /></div>
              {answerIndex !== null && <><Player ref={answerPlayer} key={`${session.id}-answer-${answerIndex}`} sessionId={session.id} turnIndex={answerIndex} turn={session.turns[answerIndex]} playing={answerPlaying} setPlaying={setAnswerPlaying} label="Animated answer" /><button className="secondary return" onClick={() => { setAnswerPlaying(false); setAnswerIndex(null); }}>Return to explainer</button></>}
              <form className="card question" onSubmit={ask}><label htmlFor="question">Ask about this document</label><div><input id="question" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="What would you like to understand?" maxLength={4000} /><button disabled={busy || !question.trim() || session.status === "deleting"}>Ask Savant</button></div><p className="hint">Asking pauses the current explanation and narration.</p></form>
              {session.turns.some((turn) => turn.question && (session.chapters ? turn.chapter_index === selectedChapter : true)) && <div className="card history"><h2>Questions</h2>{session.turns.map((turn, i) => turn.question && (!session.chapters || turn.chapter_index === selectedChapter) && <button key={i} disabled={busy} className="session" onClick={() => { setMainPlaying(false); setAnswerPlaying(false); setAnswerIndex(i); }}>{turn.question}</button>)}</div>}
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
