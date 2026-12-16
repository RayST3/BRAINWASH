import { useState } from "react";
import { api } from "../api";
import { formatCount, kindLabel, statusLabel } from "../utils";
import Icon from "./Icons";

function megabytes(bytes) {
  return `${((Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} MB`;
}

function sourceLabel(source) {
  return source.kind === "text" ? `${formatCount(source.tokens)} tokens` : megabytes(source.bytes);
}

function packLabel(pack) {
  const actual = pack.analyst_usage?.input_tokens;
  if (actual) return `${formatCount(actual)} tokens (Savant usage)`;
  const parts = [];
  if (pack.corpus.tokens) parts.push(`~${formatCount(pack.corpus.tokens)} text tokens`);
  if (pack.corpus.files) parts.push(`${pack.corpus.files} docs`);
  if (pack.corpus.images) parts.push(`${pack.corpus.images} images`);
  if (!parts.length) parts.push("0 tokens");
  return parts.join(" · ");
}

export default function Library({ packs, progress = {}, onRefresh, onUpload }) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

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

  return (
    <div className="screen-scroll">
      <header className="screen-header">
        <h1>Library</h1>
        <button className="icon-btn" onClick={onUpload} aria-label="Add pack"><Icon name="plus" /></button>
      </header>

      {error && <p className="error">{error}</p>}
      {!packs.length && <p className="muted center">No packs yet. Upload textbooks, slides or past exams.</p>}

      {packs.map((pack) => (
        <article className="pack-card" key={pack.id}>
          <header className="pack-head">
            <div>
              <h2>{pack.title}</h2>
              <p className="muted">{pack.sources.length} sources · {megabytes(pack.corpus.bytes)} · {packLabel(pack)}</p>
            </div>
            <span className={`status status-${pack.status}`}>{statusLabel(pack.status)}</span>
          </header>

          <p className="meter-label">
            {packLabel(pack)} · no retrieval
          </p>

          {progress[pack.id] && pack.status !== "ready" && pack.status !== "failed" && (
            <p className="meter-label">{progress[pack.id]}</p>
          )}

          {pack.error && <p className="error">{pack.error}</p>}

          <ul className="source-list">
            {pack.sources.map((source) => (
              <li key={source.filename}>
                <span>{source.filename}</span>
                <span className="muted">{sourceLabel(source)}</span>
              </li>
            ))}
          </ul>

          {pack.insights?.length > 0 && (
            <details className="insight-list">
              <summary>{pack.insights.length} insights</summary>
              {pack.insights.map((insight) => (
                <div className="insight-row" key={insight.id}>
                  <span className={`kind-badge kind-${insight.insight_kind}`}>{kindLabel(insight.insight_kind)}</span>
                  <span className="insight-title">{insight.title}</span>
                  <span className={`status status-${insight.status}`}>{statusLabel(insight.status)}</span>
                  {insight.skill && <span className="muted small">{insight.skill}</span>}
                  {insight.status === "failed" && (
                    <button
                      className="icon-btn"
                      onClick={() => act(insight.id, () => api.retryInsight(insight.id))}
                      aria-label="Retry reel"
                    >
                      <Icon name="refresh" size={16} />
                    </button>
                  )}
                </div>
              ))}
            </details>
          )}

          <footer className="pack-actions">
            {pack.status === "failed" && (
              <button onClick={() => act(pack.id, () => api.regeneratePack(pack.id))} disabled={busyId === pack.id}>
                Regenerate
              </button>
            )}
            <button className="danger" onClick={() => act(pack.id, () => api.deletePack(pack.id))} disabled={busyId === pack.id}>
              <Icon name="trash" size={16} /> Delete
            </button>
          </footer>
        </article>
      ))}
    </div>
  );
}
