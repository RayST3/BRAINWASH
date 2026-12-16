import { useState } from "react";
import { api } from "../api";
import { formatCount, kindLabel, statusLabel } from "../utils";
import Icon from "./Icons";

export default function Library({ packs, onRefresh, onUpload }) {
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
              <p className="muted">{pack.sources.length} sources · {formatCount(pack.corpus.tokens)} tokens</p>
            </div>
            <span className={`status status-${pack.status}`}>{statusLabel(pack.status)}</span>
          </header>

          <p className="meter-label">
            {formatCount(pack.corpus.tokens)} tokens · {pack.corpus.sources} sources · no retrieval
          </p>

          {pack.error && <p className="error">{pack.error}</p>}

          <ul className="source-list">
            {pack.sources.map((source) => (
              <li key={source.filename}>
                <span>{source.filename}</span>
                <span className="muted">{formatCount(source.tokens)} tokens</span>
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
