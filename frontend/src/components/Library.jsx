import { useEffect, useState } from "react";
import { api } from "../api";
import { collectInsights, computeCacheStats, formatContextFlex, formatCount, formatDuration, kindLabel, statusLabel } from "../utils";
import Icon from "./Icons";

const PIPELINE_STEPS = [
  { id: "prepare", label: "Ingest" },
  { id: "curriculum", label: "Read Book" },
  { id: "script", label: "Script & TTS" },
  { id: "animate", label: "Animate & Verify" },
];

const INSIGHT_KINDS = ["all", "contradiction", "gap", "recurrence", "connection"];

function activeStepIndex(status, phase, reelStages) {
  if (status === "processing") {
    return phase === "curriculum" ? 1 : 0;
  }
  const steps = Object.values(reelStages || {}).map((item) => item?.step);
  if (steps.some((s) => s === "html" || s === "verify")) return 3;
  return 2;
}

function megabytes(bytes) {
  return `${((Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} MB`;
}

function docLabel(doc) {
  return doc.kind_type === "text" ? `${formatCount(doc.tokens)} tokens` : megabytes(doc.bytes);
}

function libraryMeter(library) {
  if (!library) return "0 tokens";
  const actual = library.curriculum_usage?.input_tokens;
  if (actual) return `${formatCount(actual)} tokens (Savant usage)`;
  const corpus = library.corpus || {};
  const parts = [];
  if (corpus.tokens) parts.push(`~${formatCount(corpus.tokens)} text tokens`);
  if (corpus.files) parts.push(`${corpus.files} docs`);
  if (corpus.images) parts.push(`${corpus.images} images`);
  if (!parts.length) parts.push("0 tokens");
  return parts.join(" · ");
}

export default function Library({ library, feed = [], skills = [], progress = {}, startedAt = 0, reelStages = {}, onRefresh, onJumpToReel, onUpload }) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [section, setSection] = useState("overview");
  const [insightKind, setInsightKind] = useState("all");
  const [expandedId, setExpandedId] = useState("");
  const [stylePickerTarget, setStylePickerTarget] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isWorking = library?.status === "processing" || library?.status === "generating";

  useEffect(() => {
    if (!isWorking) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isWorking]);

  const parsedServerStart = library?.started_at ? Date.parse(library.started_at) : NaN;
  const effectiveStart = startedAt || (Number.isFinite(parsedServerStart) ? parsedServerStart : 0);
  const elapsedSec = isWorking && effectiveStart ? Math.max(0, Math.floor((nowMs - effectiveStart) / 1000)) : 0;

  const act = async (id, action) => {
    setBusyId(id);
    setError("");
    try {
      await action();
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  };

  const docs = library?.documents || [];
  const topics = library?.topics || [];
  const pendingCount = topics.filter((topic) => topic.status === "pending").length;
  const stats = computeCacheStats(library, feed);
  const insights = collectInsights(feed);
  const flaggedInsights = insights.filter((i) => i.kind === "contradiction" || i.kind === "gap");
  const contradictionCount = insights.filter((i) => i.kind === "contradiction").length;
  const gapCount = insights.filter((i) => i.kind === "gap").length;
  const visibleInsights =
    section === "flagged"
      ? flaggedInsights
      : insightKind === "all"
        ? insights
        : insights.filter((i) => i.kind === insightKind);
  const stepIdx = activeStepIndex(library?.status, progress?.phase, reelStages);
  const queuedTopics = topics.filter((t) => t.status === "queued" || t.status === "generating");
  const readyTopics = topics.filter((t) => t.status === "ready");
  const batchTotal = readyTopics.length + queuedTopics.length;
  const batchPct = batchTotal > 0 ? Math.max(8, Math.round((readyTopics.length / batchTotal) * 100)) : 0;
  const headline =
    progress?.stage ||
    (library?.status === "processing"
      ? "SubQ Savant is reading your entire library in memory..."
      : `Generating reels (${readyTopics.length} of ${batchTotal} ready)...`);

  return (
    <div className="screen-scroll">
      <header className="screen-header">
        <h1>Library</h1>
        <button className="icon-btn" onClick={onUpload} aria-label="Add documents"><Icon name="plus" /></button>
      </header>

      {(docs.length > 0 || insights.length > 0) && (
        <div className="hud-tabs library-tabs" role="tablist" aria-label="Library sections">
          <button
            className={`hud-tab ${section === "overview" ? "active" : ""}`}
            onClick={() => setSection("overview")}
          >
            Reels ({feed.length})
          </button>
          <button
            className={`hud-tab ${section === "flagged" ? "active" : ""}`}
            onClick={() => setSection("flagged")}
          >
            Contradictions &amp; Gaps ({flaggedInsights.length})
          </button>
          <button
            className={`hud-tab ${section === "insights" ? "active" : ""}`}
            onClick={() => setSection("insights")}
          >
            Insights Board ({insights.length})
          </button>
        </div>
      )}

      {error && <p className="error">{error}</p>}

      {section !== "overview" ? (
        <div className="insights-board">
          {section === "insights" && (
            <div className="chips" style={{ marginBottom: 12 }}>
              {INSIGHT_KINDS.map((kind) => {
                const count = kind === "all" ? insights.length : insights.filter((ins) => ins.kind === kind).length;
                return (
                  <button
                    key={kind}
                    className={`chip chip-btn ${insightKind === kind ? "seen" : ""}`}
                    onClick={() => setInsightKind(kind)}
                  >
                    {kind === "all" ? "All" : kindLabel(kind)} ({count})
                  </button>
                );
              })}
            </div>
          )}

          {!visibleInsights.length ? (
            <div className="empty-screen small">
              <p className="muted">
                {section === "flagged" ? "No contradiction or gap findings yet." : "No cross-library findings of this type yet."}
              </p>
            </div>
          ) : (
            <div className="insight-cards">
              {visibleInsights.map((ins, idx) => (
                <article className="insight-card" key={`${ins.bundleId}-${idx}`}>
                  <header className="insight-card-head">
                    <span className={`kind-badge kind-${ins.kind}`}>{kindLabel(ins.kind)}</span>
                    <span className="muted small">{ins.author} · {ins.chapterRef}</span>
                  </header>
                  <p className="insight-card-text">{ins.text}</p>
                  {(ins.receipts || []).map((receipt, ri) => (
                    <blockquote className="insight-quote" key={ri}>
                      <cite>{receipt.source} · {receipt.location}</cite>
                      <span>“{receipt.quote}”</span>
                    </blockquote>
                  ))}
                  <footer className="insight-card-foot">
                    <span className="muted small">{ins.reelTitle}</span>
                    <button className="hud-jump" onClick={() => onJumpToReel?.(ins.bundleId)}>
                      Watch reel →
                    </button>
                  </footer>
                </article>
              ))}
            </div>
          )}
        </div>
      ) : (
      <>
      {!docs.length && (
        <div className="empty-screen small">
          <p className="muted center">No documents yet. Upload textbooks, slides, notes, or URLs—Savant holds your entire library in memory.</p>
          <button className="primary" onClick={onUpload}>Add documents</button>
        </div>
      )}

      {docs.length > 0 && (
        <article className="pack-card">
          <header className="pack-head">
            <div>
              <h2>{library?.title || "Study Library"}</h2>
              <p className="muted">
                {docs.length} source{docs.length === 1 ? "" : "s"} · {megabytes(library?.corpus?.bytes)} · {libraryMeter(library)}
              </p>
            </div>
            <span className={`status status-${library?.status || "idle"}`}>{statusLabel(library?.status || "idle")}</span>
          </header>

          <div className="context-flex-box">
            <div className="context-flex-row">
              <strong>{formatContextFlex(library, feed)}</strong>
              {stats.cachedTokens > 0 && (
                <span className="cache-badge">{formatCount(stats.cachedTokens)} cached</span>
              )}
            </div>
            <div className="context-meter big">
              <span style={{ width: `${stats.contextPct}%` }} />
            </div>
          </div>

          {!isWorking && (
            <p className="meter-label">
              {`${libraryMeter(library)} · whole-library memory · 0 RAG`}
            </p>
          )}

          {isWorking && (
            <section className="ai-pipeline-card" aria-live="polite">
              <div className="ai-pipeline-head">
                <span className="ai-orb" />
                <div className="ai-pipeline-copy">
                  <strong>{headline}</strong>
                  <span className="muted small">
                    {progress?.detail || (library?.status === "processing" ? "0 RAG · full context pass" : `${queuedTopics.length} in progress`)}
                  </span>
                </div>
                <span className="ai-timer">{formatDuration(elapsedSec)}</span>
              </div>

              <div className="pipeline-steps">
                {PIPELINE_STEPS.map((step, idx) => {
                  const state = idx < stepIdx ? "done" : idx === stepIdx ? "active" : "pending";
                  return (
                    <div key={step.id} className={`pipeline-step ${state}`}>
                      <span className="step-dot">{state === "done" ? "✓" : idx + 1}</span>
                      <span>{step.label}</span>
                    </div>
                  );
                })}
              </div>

              {library?.status === "generating" && batchTotal > 0 ? (
                <div className="pipeline-bar">
                  <span style={{ width: `${batchPct}%` }} />
                </div>
              ) : (
                <div className="pipeline-bar indeterminate">
                  <span />
                </div>
              )}

              {queuedTopics.length > 0 && (
                <div className="active-reels-mini">
                  {queuedTopics.slice(0, 4).map((t) => {
                    const live = reelStages[t.id];
                    return (
                      <div key={t.id} className="active-reel-row">
                        <span className="active-reel-title">{t.title}</span>
                        <span className="live-chip">
                          <span className="live-chip-dot" />
                          {live?.stage || statusLabel(t.status)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {library?.error && <p className="error">{library.error}</p>}

          <ul className="source-list">
            {docs.map((doc) => (
              <li key={doc.id}>
                <span>{doc.filename}</span>
                <span className="muted" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {docLabel(doc)}
                  <button
                    className="icon-btn"
                    onClick={() => act(doc.id, () => api.deleteDocument(doc.id))}
                    disabled={busyId === doc.id}
                    aria-label={`Delete ${doc.filename}`}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </span>
              </li>
            ))}
          </ul>

          <footer className="pack-actions">
            {pendingCount > 0 && (
              <button
                onClick={() =>
                  setStylePickerTarget({
                    mode: "batch",
                    title: `Generate next ${Math.min(4, pendingCount)} reels`,
                    currentSkill: "",
                  })
                }
                disabled={busyId === "more"}
              >
                Generate next {Math.min(4, pendingCount)} ({pendingCount} left)
              </button>
            )}
            <button onClick={() => act("rebuild", () => api.rebuildLibrary())} disabled={busyId === "rebuild" || library?.status === "processing"}>
              Rebuild curriculum
            </button>
          </footer>
        </article>
      )}

      {insights.length > 0 && (
        <article className="pack-card">
          <header className="pack-head">
            <div>
              <h2>Contradictions &amp; Cross-Library Insights</h2>
              <p className="muted">
                {insights.length} finding{insights.length === 1 ? "" : "s"} ({contradictionCount} contradictions · {gapCount} gaps)
              </p>
            </div>
            <button className="hud-jump" onClick={() => setSection("insights")}>Open board →</button>
          </header>
          <div className="insight-cards">
            {insights.slice(0, 2).map((ins, idx) => (
              <button
                key={`${ins.bundleId}-${idx}`}
                className="insight-preview"
                onClick={() => onJumpToReel?.(ins.bundleId)}
              >
                <span className={`kind-badge kind-${ins.kind}`}>{kindLabel(ins.kind)}</span>
                <span className="insight-preview-text">{ins.text}</span>
              </button>
            ))}
          </div>
        </article>
      )}

      {topics.length > 0 && (
        <article className="pack-card">
          <header className="pack-head">
            <div>
              <h2>Topic Roadmap</h2>
              <p className="muted">{topics.length} teaching topics mapped across your library</p>
            </div>
          </header>

          <div className="insight-list" style={{ marginTop: 8 }}>
            {topics.map((topic) => {
              const live = reelStages[topic.id];
              const isReady = topic.status === "ready";
              const canTrigger = topic.status === "pending" || topic.status === "failed";
              const isBusy = busyId === topic.id;
              const isExpanded = expandedId === topic.id;

              const triggerAction = () => {
                if (isReady) {
                  setExpandedId((prev) => (prev === topic.id ? "" : topic.id));
                } else if (canTrigger && !isBusy) {
                  setStylePickerTarget({
                    mode: topic.status === "failed" ? "retry" : "generate",
                    topicId: topic.id,
                    title: topic.title,
                    currentSkill: topic.skill || "",
                  });
                }
              };

              return (
                <div className="topic-item" key={topic.id}>
                  <div
                    className={`insight-row ${isReady || canTrigger ? "topic-row-tappable" : ""}`}
                    onClick={isReady || canTrigger ? triggerAction : undefined}
                    role={isReady || canTrigger ? "button" : undefined}
                    tabIndex={isReady || canTrigger ? 0 : undefined}
                    onKeyDown={
                      isReady || canTrigger
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              triggerAction();
                            }
                          }
                        : undefined
                    }
                  >
                    <span className="kind-badge">{topic.chapter_ref || "Topic"}</span>
                    <span className="insight-title">{topic.title}</span>
                    <span className={`status status-${topic.status}`}>
                      {live?.stage && (topic.status === "generating" || topic.status === "queued")
                        ? live.stage
                        : statusLabel(topic.status)}
                    </span>
                    {topic.skill && <span className="muted small">{topic.skill}</span>}
                    {canTrigger && (
                      <button
                        className="icon-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerAction();
                        }}
                        disabled={isBusy}
                        aria-label={topic.status === "failed" ? "Retry reel" : "Generate reel"}
                      >
                        <Icon name={topic.status === "failed" ? "refresh" : "play"} size={15} />
                      </button>
                    )}
                  </div>

                  {isReady && isExpanded && (
                    <div className="topic-actions">
                      <button className="topic-action-primary" onClick={() => onJumpToReel?.(topic.id)}>
                        <Icon name="play" size={13} filled /> Watch
                      </button>
                      <button
                        onClick={() => {
                          setExpandedId("");
                          act(topic.id, () => api.generateTopic(topic.id, topic.skill || null));
                        }}
                        disabled={isBusy}
                      >
                        <Icon name="refresh" size={13} /> Regenerate
                      </button>
                      <button
                        onClick={() =>
                          setStylePickerTarget({
                            mode: "generate",
                            topicId: topic.id,
                            title: topic.title,
                            currentSkill: topic.skill || "",
                          })
                        }
                        disabled={isBusy}
                      >
                        Change style
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </article>
      )}
      </>
      )}

      {stylePickerTarget && (
        <div className="sheet-backdrop" onClick={() => setStylePickerTarget(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <header className="sheet-header">
              <div>
                <p className="muted small" style={{ margin: "0 0 4px" }}>
                  Choose animation style
                </p>
                <h2>{stylePickerTarget.title}</h2>
              </div>
              <button className="icon-btn" onClick={() => setStylePickerTarget(null)} aria-label="Close style picker">x</button>
            </header>

            <div className="style-picker-list">
              <button
                className="style-option random"
                onClick={() => {
                  const target = stylePickerTarget;
                  setStylePickerTarget(null);
                  setExpandedId("");
                  if (target.mode === "batch") act("more", () => api.moreReels(null));
                  else if (target.mode === "retry") act(target.topicId, () => api.retryTopic(target.topicId, null));
                  else act(target.topicId, () => api.generateTopic(target.topicId, null));
                }}
              >
                <strong>Random (Surprise me)</strong>
                <span className="muted small">Pick any visual style</span>
              </button>

              {skills.map((skill) => {
                const current = stylePickerTarget.currentSkill === skill.id;
                return (
                  <button
                    key={skill.id}
                    className={`style-option ${current ? "current" : ""}`}
                    onClick={() => {
                      const target = stylePickerTarget;
                      setStylePickerTarget(null);
                      setExpandedId("");
                      if (target.mode === "batch") act("more", () => api.moreReels(skill.id));
                      else if (target.mode === "retry") act(target.topicId, () => api.retryTopic(target.topicId, skill.id));
                      else act(target.topicId, () => api.generateTopic(target.topicId, skill.id));
                    }}
                  >
                    <span>{skill.label}</span>
                    {current && <span className="small" style={{ color: "var(--ok)" }}>Current</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
