import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import AgentProgressHUD from "./components/AgentProgressHUD.jsx";
import InteractiveCanvasBg from "./components/InteractiveCanvasBg.jsx";
import SourceMinimap from "./components/SourceMinimap.jsx";
import Player from "./Player.jsx";
import { HtmlStreamDecoder, readEventStream } from "./generationStream.js";

async function request(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.detail || `Request failed (${response.status})`);
  return body;
}

const IDLE_PROGRESS = {
  active: false,
  stage: "",
  reasoningText: "",
  reasoningChars: 0,
  outputChars: 0,
  startedAt: 0,
};

function fileTypeBadge(item) {
  const name = (item?.filename || "").toLowerCase();
  if (item?.is_image || /\.(png|jpe?g|webp)$/.test(name)) return { tag: "IMG", cls: "img" };
  if (name.endsWith(".pdf")) return { tag: "PDF", cls: "pdf" };
  if (name.endsWith(".md")) return { tag: "MD", cls: "md" };
  return { tag: "DOC", cls: "doc" };
}

function formatFileSize(bytes) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function App() {
  const [sessions, setSessions] = useState([]);
  const [session, setSession] = useState(null);
  const [source, setSource] = useState(null);
  const [ingestMode, setIngestMode] = useState("file");
  const [file, setFile] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const [sourceUrl, setSourceUrl] = useState("");
  const [repoSearchQuery, setRepoSearchQuery] = useState("");
  const [sidebarFilter, setSidebarFilter] = useState("");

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
  const [progress, setProgress] = useState(IDLE_PROGRESS);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [activeTab, setActiveTab] = useState("new"); // "new" | "workspace"
  const [showConnections, setShowConnections] = useState(false);
  const [activeScene, setActiveScene] = useState(null);
  const [activeCitationIndex, setActiveCitationIndex] = useState(null);
  const [interrupted, setInterrupted] = useState(false);
  const [listening, setListening] = useState(false);
  const [cursorOffset, setCursorOffset] = useState({ x: 0, y: 0 });
  const [previewNode, setPreviewNode] = useState(0);
  const [fastMode, setFastMode] = useState(false);

  const mainPlayer = useRef(null);
  const answerPlayer = useRef(null);
  const pendingHtml = useRef([]);
  const pendingFrame = useRef(null);
  const questionInputRef = useRef(null);
  const shellRef = useRef(null);
  const pointerTarget = useRef({ x: 0.5, y: 0.35 });
  const pointerCurrent = useRef({ x: 0.5, y: 0.35 });

  const refresh = useCallback(async () => setSessions(await request("/api/sessions")), []);

  useEffect(() => {
    refresh().catch((err) => setError(err.message));
    request("/api/skills")
      .then(setSkills)
      .catch((err) => setError(`Could not load animation skills: ${err.message}`));
  }, [refresh]);

  useEffect(() => {
    if (!session?.id) {
      setSource(null);
      return undefined;
    }
    let cancelled = false;
    fetch(`/api/sessions/${session.id}/source`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.available === "boolean") {
          setSource(data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session?.id]);

  useEffect(() => {
    let rafId = 0;
    function loop() {
      pointerCurrent.current.x += (pointerTarget.current.x - pointerCurrent.current.x) * 0.14;
      pointerCurrent.current.y += (pointerTarget.current.y - pointerCurrent.current.y) * 0.14;
      if (shellRef.current) {
        shellRef.current.style.setProperty("--mx", `${(pointerCurrent.current.x * 100).toFixed(2)}%`);
        shellRef.current.style.setProperty("--my", `${(pointerCurrent.current.y * 100).toFixed(2)}%`);
      }
      rafId = requestAnimationFrame(loop);
    }
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, []);

  function handlePointerMove(event) {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const nx = event.clientX / vw;
    const ny = event.clientY / vh;
    pointerTarget.current = { x: nx, y: ny };
    setCursorOffset({ x: (nx - 0.5) * 2, y: (ny - 0.5) * 2 });

    const target = event.target.closest?.(".reactive-card, .skill-pill, .quick-chapter-card, .tree-item");
    if (target) {
      const rect = target.getBoundingClientRect();
      target.style.setProperty("--card-x", `${event.clientX - rect.left}px`);
      target.style.setProperty("--card-y", `${event.clientY - rect.top}px`);
    }
  }

  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return undefined;
    try {
      const ctx = gsap.context(() => {
        gsap.fromTo(
          ".studio-onboarding .reactive-card, .workspace-split .reactive-card",
          { opacity: 0, y: 12, scale: 0.985 },
          { opacity: 1, y: 0, scale: 1, duration: 0.38, stagger: 0.05, ease: "power3.out", clearProps: "transform" },
        );
      }, shellRef);
      return () => ctx.revert();
    } catch {
      return undefined;
    }
  }, [activeTab, session?.id]);

  useEffect(() => {
    function onKeyDown(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "\\") {
        event.preventDefault();
        setInspectorOpen((v) => !v);
        return;
      }
      if (event.code !== "Space" || !session?.turns?.length || busy || activeTab !== "workspace") return;
      const tag = event.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button") return;
      event.preventDefault();
      (answerIndex === null ? mainPlayer : answerPlayer).current?.pause();
      setMainPlaying(false);
      setAnswerPlaying(false);
      setInterrupted(true);
      questionInputRef.current?.focus();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [session, busy, answerIndex, activeTab]);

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

  async function run(action, stage = "reasoning") {
    setBusy(true);
    setError("");
    setProgress({
      active: true,
      stage,
      reasoningText: "",
      reasoningChars: 0,
      outputChars: 0,
      startedAt: Date.now(),
    });
    try {
      await action();
    } catch (err) {
      setError(err.message);
      setGenerationStatus((status) => (status.startsWith("Uploading") || status.startsWith("Fetching") ? "Ingestion failed." : status));
      try {
        await refresh();
      } catch {
        /* The original error remains visible. */
      }
    } finally {
      setBusy(false);
      setProgress((prev) => ({ ...prev, active: false }));
    }
  }

  function selectSession(item) {
    resetProgress();
    setGenerationStatus("");
    setProgress(IDLE_PROGRESS);
    setMainPlaying(false);
    setAnswerPlaying(false);
    setAnswerIndex(null);
    setSelectedChapter(null);
    setQuestion("");
    setInterrupted(false);
    setActiveCitationIndex(null);
    setActiveScene(item?.turns?.[0]?.scenes?.[0] || null);
    setSession(item);
    setActiveTab(item ? "workspace" : "new");
  }

  async function streamGeneration(current, payload, outline = false) {
    const parser = new HtmlStreamDecoder();
    let completed = null;
    setGenerationStatus(outline ? "Preparing the chapter outline..." : "Waiting for Savant...");
    setProgress((prev) => ({
      ...prev,
      active: true,
      stage: "waiting",
      startedAt: prev.startedAt || Date.now(),
    }));
    try {
      const endpoint = outline ? "chapters" : "generate";
      const response = await fetch(`/api/sessions/${current.id}/${endpoint}/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.detail || `Request failed (${response.status})`);
      }
      await readEventStream(response, (event) => {
        if (event.type === "status") {
          const stages = {
            processing: "Savant is indexing the source...",
            waiting: outline ? "Waiting for Savant to outline the material..." : "Waiting for Savant...",
            reasoning: "Savant is reasoning...",
            saving: outline ? "Saving the chapter outline..." : "Saving the completed explanation...",
          };
          if (stages[event.stage]) setGenerationStatus(stages[event.stage]);
          setProgress((prev) => ({ ...prev, stage: event.stage || prev.stage }));
        } else if (event.type === "reasoning") {
          const chunk = event.text || "";
          setProgress((prev) => ({
            ...prev,
            stage: "reasoning",
            reasoningText: `${prev.reasoningText}${chunk}`,
            reasoningChars: prev.reasoningChars + chunk.length,
          }));
        } else if (event.type === "delta") {
          setGenerationStatus(
            outline ? "Savant is dividing the material into chapters..." : "Savant is generating the explanation...",
          );
          setProgress((prev) => ({
            ...prev,
            stage: "synthesizing",
            outputChars: prev.outputChars + (event.text?.length || 0),
          }));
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
      setGenerationStatus(
        outline ? "Chapter outline complete. Select a chapter to generate its animation." : "Generation complete.",
      );
      return completed;
    } catch (streamErr) {
      let latest;
      try {
        latest = await request(`/api/sessions/${current.id}`);
      } catch (reconcileError) {
        throw new Error(`${streamErr.message}. Could not check whether the response was saved: ${reconcileError.message}`);
      }
      if (outline && latest.chapters && !current.chapters) {
        setGenerationStatus("Chapter outline complete. Select a chapter to generate its animation.");
        return latest;
      }
      if (!outline && latest.turns.length > current.turns.length) {
        const newTurns = latest.turns.slice(current.turns.length);
        if (
          newTurns.length !== 1
          || newTurns[0].question !== (payload.question ?? null)
          || (payload.chapter_index != null && newTurns[0].chapter_index !== payload.chapter_index)
        ) {
          throw new Error("The session changed while checking the result. Refresh before retrying.");
        }
        setGenerationStatus("Generation complete.");
        return latest;
      }
      setGenerationStatus(outline ? "Chapter outlining stopped." : "Generation stopped. Partial code is shown below.");
      throw new Error(`${streamErr.message}. You can retry; another request may incur a charge.`);
    } finally {
      flushHtml();
    }
  }

  async function create(event) {
    event.preventDefault();
    if (!style) return;
    if (ingestMode === "file" && !file) return;
    if (ingestMode === "url" && !sourceUrl.trim()) return;

    resetProgress();
    setGenerationStatus(
      ingestMode === "url" ? "Fetching repository or article & bundling Markdown..." : "Uploading the document...",
    );
    await run(async () => {
      let created;
      if (ingestMode === "url") {
        created = await request("/api/sessions/ingest-url?defer_processing=true", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: sourceUrl.trim(),
            style,
            initial_prompt: initialPrompt,
            search_query: repoSearchQuery.trim(),
          }),
        });
      } else {
        const data = new FormData();
        data.append("file", file);
        data.append("style", style);
        data.append("initial_prompt", initialPrompt);
        created = await request("/api/sessions?defer_processing=true", { method: "POST", body: data });
      }
      selectSession(created);
      await refresh();
      const outlined = await streamGeneration(created, {}, true);
      setSession(outlined);
      await refresh();
    }, "uploading");
  }

  async function outlineChapters() {
    resetProgress();
    setGenerationStatus("Waiting for Savant...");
    await run(async () => {
      const outlined = await streamGeneration(session, {}, true);
      setSession(outlined);
      await refresh();
    }, "waiting");
  }

  async function selectChapter(index) {
    setMainPlaying(false);
    setAnswerPlaying(false);
    setAnswerIndex(null);
    setQuestion("");
    setInterrupted(false);
    setSelectedChapter(index);
    setActiveTab("workspace");
    resetProgress();
    setGenerationStatus("");
    if (session.turns.some((turn) => turn.question === null && turn.chapter_index === index)) return;
    await run(async () => {
      const generated = await streamGeneration(session, {
        chapter_index: index,
        ...(fastMode ? { fast: true } : {}),
      });
      setSession(generated);
      await refresh();
      setMainPlaying(true);
    }, "waiting");
  }

  async function ask(event) {
    event.preventDefault();
    if (!question.trim()) return;
    const position = (answerIndex === null ? mainPlayer : answerPlayer).current?.pause();
    setMainPlaying(false);
    setAnswerPlaying(false);
    setInterrupted(true);
    resetProgress();
    setGenerationStatus("Waiting for Savant...");
    await run(async () => {
      const updated = await streamGeneration(session, {
        question: question.trim(),
        ...(position && { turn_index: answerIndex ?? mainTurnIndex, ...position }),
        ...(fastMode ? { fast: true } : {}),
      });
      setSession(updated);
      setQuestion("");
      setInterrupted(false);
      setAnswerIndex(updated.turns.length - 1);
      await refresh();
      setAnswerPlaying(true);
    }, "reasoning");
  }

  async function remove() {
    if (!window.confirm("Delete this session and its uploaded file from Savant?")) return;
    await run(async () => {
      setMainPlaying(false);
      setAnswerPlaying(false);
      await request(`/api/sessions/${session.id}`, { method: "DELETE" });
      selectSession(null);
      await refresh();
    }, "validating");
  }

  function startVoiceInput() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec || listening) return;
    const rec = new SpeechRec();
    rec.lang = "en-US";
    rec.interimResults = true;
    setListening(true);
    setInterrupted(true);
    (answerIndex === null ? mainPlayer : answerPlayer).current?.pause();
    setMainPlaying(false);
    setAnswerPlaying(false);
    rec.onresult = (e) => {
      const transcript = Array.from(e.results)
        .map((r) => r[0]?.transcript || "")
        .join(" ");
      setQuestion(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => {
      setListening(false);
      questionInputRef.current?.focus();
    };
    rec.start();
  }

  const handleActiveSceneChange = useCallback((_, sc) => {
    setActiveScene(sc);
    setActiveCitationIndex(null);
  }, []);

  const filteredSessions = useMemo(() => {
    const list = sessions.map((item) => (session && item.id === session.id ? session : item));
    if (session && !list.some((item) => item.id === session.id)) {
      list.unshift(session);
    }
    const q = sidebarFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter((item) => item.filename.toLowerCase().includes(q));
  }, [sessions, session, sidebarFilter]);

  const mainTurnIndex = session?.chapters
    ? session.turns.findIndex((turn) => turn.question === null && turn.chapter_index === selectedChapter)
    : 0;
  const mainTurn = session?.turns?.[mainTurnIndex];
  const displayedTurn = answerIndex !== null ? session?.turns?.[answerIndex] : mainTurn;
  const activeChapterObj =
    session?.chapters && selectedChapter != null ? session.chapters[selectedChapter] : null;
  const canCreate = !busy && Boolean(style) && (ingestMode === "file" ? Boolean(file) : Boolean(sourceUrl.trim()));

  return (
    <div ref={shellRef} className="ide-shell" onPointerMove={handlePointerMove}>
      <InteractiveCanvasBg pointerRef={pointerTarget} />
      <div className="ambient-grid" aria-hidden="true" />
      <div className="cursor-aurora" aria-hidden="true" />

      {/* Top VS Code / Obsidian Titlebar */}
      <header className="ide-titlebar">
        <div className="titlebar-left">
          <span className="brand-gem" aria-hidden="true">✦</span>
          <span className="brand-name">Savant Studio</span>
          {session && (
            <span className="title-breadcrumb">
              <span className="crumb-sep">/</span>
              <span className="crumb-file">{session.filename}</span>
            </span>
          )}
        </div>

        <div className="titlebar-actions">
          <button
            type="button"
            className={`icon-pill ${fastMode ? "turbo-on" : ""}`}
            onClick={() => setFastMode((v) => !v)}
            title="Turbo Graph emits compact JSON manifests compiled to GSAP/SVG instead of slow raw HTML codegen"
          >
            {fastMode ? "⚡ Turbo Graph: ON" : "⚡ Turbo Graph: OFF"}
          </button>
          <button
            type="button"
            className={`icon-pill ${sidebarOpen ? "active" : ""}`}
            onClick={() => setSidebarOpen((v) => !v)}
            title="Toggle Explorer Sidebar (Ctrl+B)"
          >
            Explorer
          </button>
          {session && (
            <button
              type="button"
              className={`icon-pill ${inspectorOpen ? "active" : ""}`}
              onClick={() => setInspectorOpen((v) => !v)}
              title="Toggle Source Inspector (Ctrl+\)"
            >
              Source Map
            </button>
          )}
          <button
            type="button"
            className="icon-pill primary-soft"
            onClick={() => setActiveTab("new")}
          >
            + New Source
          </button>
          {session && (
            <button type="button" className="danger-pill" onClick={remove} disabled={busy}>
              Delete session
            </button>
          )}
        </div>
      </header>

      <div className="ide-body">
        {/* Far-Left Activity Rail */}
        <nav className="activity-rail" aria-label="Workspace views">
          <button
            type="button"
            className={`rail-btn ${sidebarOpen ? "active" : ""}`}
            onClick={() => setSidebarOpen((v) => !v)}
            title="Explorer"
            aria-label="Toggle Explorer"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M3 7v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7l-2-2H5a2 2 0 0 0-2 2z" />
            </svg>
          </button>
          <button
            type="button"
            className={`rail-btn ${activeTab === "new" ? "active" : ""}`}
            onClick={() => setActiveTab("new")}
            title="Ingest File, GitHub Repo, or Blog"
            aria-label="New Source"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <path d="M12 5v14M5 12h14" strokeLinecap="round" />
            </svg>
          </button>
          {session && (
            <button
              type="button"
              className={`rail-btn ${inspectorOpen ? "active" : ""}`}
              onClick={() => setInspectorOpen((v) => !v)}
              title="Source & Dependency Radar"
              aria-label="Toggle Source Inspector"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </nav>

        {/* Left VS Code / Obsidian File Explorer Sidebar */}
        {sidebarOpen && (
          <aside className="explorer-sidebar" aria-label="Document explorer">
            <div className="sidebar-section-head">
              <span>Explorer</span>
              <button
                type="button"
                className="sidebar-add-btn"
                onClick={() => setActiveTab("new")}
                title="Add document or URL"
              >
                + Add
              </button>
            </div>

            <div className="sidebar-search">
              <input
                type="search"
                value={sidebarFilter}
                onChange={(e) => setSidebarFilter(e.target.value)}
                placeholder="Filter vault..."
                aria-label="Filter saved documents"
              />
            </div>

            <div className="tree-scroll">
              <div className="tree-group-label">Documents & Sources ({filteredSessions.length})</div>
              {filteredSessions.length === 0 && (
                <p className="sidebar-empty">Your uploaded docs, GitHub repos, and web articles appear here.</p>
              )}

              <div className="tree-list">
                {filteredSessions.map((item) => {
                  const badge = fileTypeBadge(item);
                  const isSelected = session?.id === item.id;
                  return (
                    <div key={item.id} className="tree-node">
                      <button
                        disabled={busy}
                        className={`tree-item session ${isSelected ? "selected" : ""}`}
                        onClick={() => selectSession(item)}
                      >
                        <span className={`file-badge ${badge.cls}`}>{badge.tag}</span>
                        <span className="tree-name">{item.filename}</span>
                        <small className={`status-tag ${item.status}`}>{item.status}</small>
                      </button>

                      {isSelected && item.chapters && (
                        <div className="tree-children chapters">
                          <div className="tree-sub-label">Chapters</div>
                          {item.chapters.map((chapter, index) => {
                            const ready = item.turns.some(
                              (turn) => turn.question === null && turn.chapter_index === index,
                            );
                            return (
                              <button
                                key={index}
                                disabled={busy}
                                className={`tree-child session ${selectedChapter === index ? "selected" : ""}`}
                                onClick={() => selectChapter(index)}
                              >
                                <span className={`chapter-dot ${ready ? "ready" : ""}`} />
                                <span className="tree-name">
                                  {index + 1}. {chapter.title}
                                </span>
                                <small>{ready ? "Ready to play" : "Select to generate"}</small>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {isSelected && item.turns.some((turn) => turn.question && (item.chapters ? turn.chapter_index === selectedChapter : true)) && (
                        <div className="tree-children history">
                          <div className="tree-sub-label">Questions</div>
                          {item.turns.map(
                            (turn, i) =>
                              turn.question
                              && (!item.chapters || turn.chapter_index === selectedChapter) && (
                                <button
                                  key={i}
                                  disabled={busy}
                                  className={`tree-child session ${answerIndex === i ? "selected" : ""}`}
                                  onClick={() => {
                                    setMainPlaying(false);
                                    setAnswerPlaying(false);
                                    setInterrupted(false);
                                    setActiveTab("workspace");
                                    setAnswerIndex(i);
                                  }}
                                >
                                  <span className="q-mark">?</span>
                                  <span className="tree-name">{turn.question}</span>
                                </button>
                              ),
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </aside>
        )}

        {/* Center Workbench */}
        <main className="workbench-main">
          {/* VS Code Editor Tabs */}
          <div className="editor-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "new" || !session}
              className={`editor-tab ${activeTab === "new" || !session ? "active" : ""}`}
              onClick={() => setActiveTab("new")}
            >
              <span className="tab-dot plus">+</span>
              <span>New Explainer</span>
            </button>
            {session && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "workspace"}
                className={`editor-tab ${activeTab === "workspace" ? "active" : ""}`}
                onClick={() => setActiveTab("workspace")}
              >
                <span className="tab-dot live" />
                <span>{session.filename}</span>
              </button>
            )}
          </div>

          <div className="workbench-content">
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}

            {fastMode && (
              <div className="turbo-notice" role="note">
                ⚡ <strong>Turbo Graph is ON:</strong> Generates fast unified SVG/GSAP diagrams and ignores the custom skill&apos;s visual engine. Turn it OFF in the top bar to use the full {style || "selected"} skill style.
              </div>
            )}

            <AgentProgressHUD progress={progress} generationStatus={generationStatus} liveHtml={liveHtml} />

            {/* New Explainer / Ingestion Studio */}
            {(activeTab === "new" || !session) && (
              <div className="studio-onboarding">
                <div className="studio-hero">
                  <h1>Turn documents, repos &amp; articles into living animations</h1>
                  <p>
                    Drop a PDF, paste a GitHub repository link, or ingest a technical blog—Savant outlines chapters and builds interactive, narrated scenes.
                  </p>
                </div>

                <div className="studio-grid">
                  <form onSubmit={create} className="ingest-card reactive-card">
                    <div className="segmented-switch" role="tablist" aria-label="Source input mode">
                      <button
                        type="button"
                        className={`seg-btn ${ingestMode === "file" ? "active" : ""}`}
                        onClick={() => setIngestMode("file")}
                      >
                        Upload File
                      </button>
                      <button
                        type="button"
                        className={`seg-btn ${ingestMode === "url" ? "active" : ""}`}
                        onClick={() => setIngestMode("url")}
                      >
                        GitHub Repo / Blog URL
                      </button>
                    </div>

                    {ingestMode === "file" ? (
                      <div
                        key="mode-file"
                        className={`dropzone ${dragActive ? "dragging" : ""} ${file ? "has-file" : ""}`}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragActive(true);
                        }}
                        onDragLeave={() => setDragActive(false)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setDragActive(false);
                          if (e.dataTransfer.files?.[0]) setFile(e.dataTransfer.files[0]);
                        }}
                      >
                        <label htmlFor="source-file-input" className="dropzone-title">
                          Document or image
                        </label>
                        <div className="dropzone-label">
                          <input
                            id="source-file-input"
                            key="file-input"
                            required={ingestMode === "file"}
                            type="file"
                            accept=".pdf,.doc,.docx,.txt,.md,.csv,.tsv,.json,.jsonl,.xml,.png,.jpg,.jpeg,.webp"
                            onChange={(event) => setFile(event.target.files[0])}
                          />
                          <span className="dropzone-visual">
                            <span className="dropzone-icon" aria-hidden="true">↑</span>
                            {file ? (
                              <span className="selected-file-pill">
                                <strong>{file.name}</strong>
                                <small>{formatFileSize(file.size)}</small>
                              </span>
                            ) : (
                              <span className="dropzone-copy">
                                <strong>Drop a file here or click to browse</strong>
                                <small>PDF, DOCX, Markdown, CSV, JSON, XML (50 MiB) or PNG/JPG/WebP (10 MiB)</small>
                              </span>
                            )}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div key="mode-url" className="url-ingest-fields">
                        <label>
                          GitHub repository or article URL
                          <input
                            key="url-input"
                            required={ingestMode === "url"}
                            type="url"
                            value={sourceUrl}
                            onChange={(e) => setSourceUrl(e.target.value)}
                            placeholder="https://github.com/owner/repo or https://blog.example.com/post"
                          />
                        </label>
                        <label>
                          Repository search / topic filter (optional)
                          <input
                            key="search-input"
                            type="text"
                            value={repoSearchQuery}
                            onChange={(e) => setRepoSearchQuery(e.target.value)}
                            placeholder="e.g. attention routing, auth middleware, transformer"
                            maxLength={400}
                          />
                        </label>
                      </div>
                    )}

                    <div className="skill-picker-block">
                      <label htmlFor="skill-select" className="field-label">
                        Animation skill
                      </label>
                      {skills.length > 0 && (
                        <div className="skill-pills" aria-hidden="true">
                          {skills.map((skill) => (
                            <button
                              key={skill.id}
                              type="button"
                              className={`skill-pill ${style === skill.id ? "active" : ""}`}
                              onClick={() => setStyle(skill.id)}
                            >
                              {skill.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <select
                        id="skill-select"
                        aria-label="Animation skill"
                        value={style}
                        onChange={(event) => setStyle(event.target.value)}
                        className="skill-select-sr"
                      >
                        <option value="">Select a skill</option>
                        {skills.map((skill) => (
                          <option key={skill.id} value={skill.id}>
                            {skill.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="field-block">
                      Additional instructions (optional)
                      <textarea
                        value={initialPrompt}
                        onChange={(event) => setInitialPrompt(event.target.value)}
                        maxLength={4000}
                        placeholder="Focus on intuitive explanations, architecture diagrams, and concrete examples..."
                      />
                    </label>

                    <button className="primary-cta full" disabled={!canCreate}>
                      Create explainer
                    </button>
                  </form>

                  <aside className="interactive-preview reactive-card" aria-label="Interactive canvas preview">
                    <div className="preview-head">
                      <span className="eyebrow">Interactive Living Canvas</span>
                      <span className="preview-pill">Reactive Rig</span>
                    </div>
                    <svg viewBox="0 0 360 220" className="preview-svg">
                      <defs>
                        <linearGradient id="prev-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="#60a5fa" />
                          <stop offset="50%" stopColor="#a78bfa" />
                          <stop offset="100%" stopColor="#34d399" />
                        </linearGradient>
                      </defs>
                      <path
                        d="M 55 58 C 120 58, 120 110, 180 110 C 240 110, 240 58, 305 58"
                        fill="none"
                        stroke="url(#prev-grad)"
                        strokeWidth="2"
                        strokeDasharray="6 5"
                        className="hud-flow-path"
                      />
                      <path
                        d="M 55 158 C 120 158, 120 110, 180 110 C 240 110, 240 158, 305 158"
                        fill="none"
                        stroke="rgba(167,139,250,0.45)"
                        strokeWidth="1.6"
                        strokeDasharray="5 5"
                        className="hud-flow-path"
                      />
                      {[
                        { x: 55, y: 58, label: "Ingest" },
                        { x: 55, y: 158, label: "Chapters" },
                        { x: 305, y: 58, label: "GSAP/3D" },
                        { x: 305, y: 158, label: "Kokoro" },
                      ].map((node, idx) => (
                        <g
                          key={node.label}
                          transform={`translate(${node.x}, ${node.y})`}
                          className="preview-node"
                          onMouseEnter={() => setPreviewNode(idx)}
                          onClick={() => setPreviewNode(idx)}
                        >
                          <circle
                            r={previewNode === idx ? 22 : 18}
                            fill={previewNode === idx ? "rgba(139,92,246,0.28)" : "rgba(15,23,42,0.9)"}
                            stroke="url(#prev-grad)"
                            strokeWidth={previewNode === idx ? "2" : "1.2"}
                          />
                          <text y="4" textAnchor="middle" fill="#e2e8f0" fontSize="9.5" fontFamily="Poppins, sans-serif">
                            {node.label}
                          </text>
                        </g>
                      ))}
                      <g
                        transform={`translate(${180 + cursorOffset.x * 8}, ${110 + cursorOffset.y * 6})`}
                      >
                        <circle r="34" fill="none" stroke="url(#prev-grad)" strokeWidth="1.5" opacity="0.55" className="narrator-wave-ring" />
                        <circle r="26" fill="#0f172a" stroke="url(#prev-grad)" strokeWidth="2" />
                        <g transform={`translate(${cursorOffset.x * 3.5}, ${cursorOffset.y * 2.5})`}>
                          <circle cx="-7" cy="-4" r="2.8" fill="#e2e8f0" />
                          <circle cx="7" cy="-4" r="2.8" fill="#e2e8f0" />
                          <circle cx="-6.5" cy="-4" r="1.2" fill="#0f172a" />
                          <circle cx="7.5" cy="-4" r="1.2" fill="#0f172a" />
                        </g>
                        <path
                          d={previewNode % 2 === 0 ? "M -7 6 Q 0 11 7 6" : "M -7 6 Q 0 14 7 6"}
                          fill="none"
                          stroke="#e2e8f0"
                          strokeWidth="2"
                          strokeLinecap="round"
                        />
                      </g>
                    </svg>
                    <p className="preview-caption">
                      {[
                        "Ingest PDFs, GitHub repositories, or technical blogs into Savant's cached context.",
                        "Outline chapters on demand—generate and explore one section at a time.",
                        "Deterministic GSAP & Three.js scenes scrub smoothly at 60fps.",
                        "Local Kokoro narration drives real-time lip-sync and Spacebar interruption.",
                      ][previewNode]}
                    </p>
                  </aside>
                </div>
              </div>
            )}

            {/* Active Session Canvas */}
            {session && activeTab === "workspace" && (
              <div key={session.id} className="workspace-split">
                <div className="stage-column">
                  {session.status === "deleting" && (
                    <div className="error">Remote deletion is pending. Select Delete session to retry.</div>
                  )}

                  {!session.chapters && !session.turns.length && session.status !== "deleting" && (
                    <div className="empty-stage reactive-card">
                      <h2>Ready to map this source</h2>
                      <p>Create a chapter outline first, then generate animated explainers chapter by chapter.</p>
                      <button className="primary-cta" disabled={busy} onClick={outlineChapters}>
                        Create chapter outline
                      </button>
                    </div>
                  )}

                  {session.chapters && !mainTurn && (
                    <div className="empty-stage reactive-card">
                      <h2>Select a chapter from the Explorer</h2>
                      <p>Pick any chapter in the left sidebar (or below) to synthesize its animated explainer.</p>
                      <div className="quick-chapters">
                        {session.chapters.map((chapter, index) => (
                          <button
                            key={index}
                            type="button"
                            disabled={busy}
                            className="quick-chapter-card"
                            onClick={() => selectChapter(index)}
                          >
                            <span className="q-idx">Chapter {index + 1}</span>
                            <strong>{chapter.title}</strong>
                            <small>{chapter.scope}</small>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {mainTurn && (
                    <>
                      <div hidden={answerIndex !== null}>
                        <Player
                          ref={mainPlayer}
                          key={`${session.id}-main-${mainTurnIndex}`}
                          sessionId={session.id}
                          turnIndex={mainTurnIndex}
                          turn={mainTurn}
                          playing={mainPlaying}
                          setPlaying={setMainPlaying}
                          label={session.chapters ? "Chapter explainer" : "Main explainer"}
                          interrupted={interrupted}
                          thinking={busy}
                          questionText={question}
                          statusText={generationStatus}
                          showConnections={showConnections}
                          onToggleConnections={() => setShowConnections(!showConnections)}
                          onSelectCitation={(_, idx) => setActiveCitationIndex(idx)}
                          onActiveSceneChange={answerIndex === null ? handleActiveSceneChange : undefined}
                          cursorOffset={cursorOffset}
                        />
                      </div>

                      {answerIndex !== null && (
                        <div className="answer-stage-wrap">
                          <Player
                            ref={answerPlayer}
                            key={`${session.id}-answer-${answerIndex}`}
                            sessionId={session.id}
                            turnIndex={answerIndex}
                            turn={session.turns[answerIndex]}
                            playing={answerPlaying}
                            setPlaying={setAnswerPlaying}
                            label="Animated answer"
                            interrupted={interrupted}
                            thinking={busy}
                            questionText={question}
                            statusText={generationStatus}
                            showConnections={showConnections}
                            onToggleConnections={() => setShowConnections(!showConnections)}
                            onSelectCitation={(_, idx) => setActiveCitationIndex(idx)}
                            onActiveSceneChange={handleActiveSceneChange}
                            cursorOffset={cursorOffset}
                          />
                          <button
                            type="button"
                            className="secondary return"
                            onClick={() => {
                              setAnswerPlaying(false);
                              setInterrupted(false);
                              setAnswerIndex(null);
                            }}
                          >
                            Return to explainer
                          </button>
                        </div>
                      )}

                      <form className={`interruption-dock reactive-card ${interrupted ? "active" : ""}`} onSubmit={ask}>
                        <div className="dock-head">
                          <label htmlFor="question">Ask about this document</label>
                          <span className="shortcut-hint">Space to pause &amp; interrupt</span>
                        </div>
                        <div className="dock-row">
                          <button
                            type="button"
                            className={`mic-btn ${listening ? "listening" : ""}`}
                            onClick={startVoiceInput}
                            title="Speak your question"
                            aria-label="Speak question"
                          >
                            {listening ? "●" : "🎙"}
                          </button>
                          <input
                            ref={questionInputRef}
                            id="question"
                            value={question}
                            onFocus={() => setInterrupted(true)}
                            onBlur={() => {
                              if (!question.trim() && !busy) setInterrupted(false);
                            }}
                            onChange={(event) => setQuestion(event.target.value)}
                            placeholder="Ask a question about this scene or source..."
                            maxLength={4000}
                          />
                          <button className="primary-cta" disabled={busy || !question.trim() || session.status === "deleting"}>
                            Ask Savant
                          </button>
                        </div>
                      </form>
                    </>
                  )}
                </div>

                {inspectorOpen && (
                  <aside className="inspector-column">
                    <SourceMinimap
                      session={session}
                      source={source}
                      activeScene={activeScene}
                      activeChapter={activeChapterObj}
                      activeCitationIndex={activeCitationIndex}
                      onSelectCitation={(_, idx) => setActiveCitationIndex(idx)}
                      showConnections={showConnections}
                      connections={displayedTurn?.connections || []}
                    />
                  </aside>
                )}
              </div>
            )}
          </div>
        </main>
      </div>

      {/* VS Code Bottom Status Bar */}
      <footer className="ide-statusbar">
        <div className="statusbar-left">
          <span className="status-item accent">✦ subq-savant-1.4</span>
          {session && <span className="status-item">{session.style}</span>}
          <span className="status-item">{busy ? "Streaming…" : "Ready"}</span>
        </div>
        <div className="statusbar-right">
          <span className="status-item">Space: Interrupt</span>
          <span className="status-item">Ctrl+B: Explorer</span>
        </div>
      </footer>
    </div>
  );
}
