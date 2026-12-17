import { useEffect, useMemo, useRef, useState } from "react";
import { prefetchBundle } from "../api";
import { collectInsights, computeCacheStats, formatContextFlex, kindLabel } from "../utils";
import Icon from "./Icons";
import ReelCard from "./ReelCard";

const INSIGHT_KINDS = ["all", "contradiction", "gap", "recurrence", "connection"];

export default function Feed({
  items,
  library,
  progress = {},
  loading,
  muted,
  view = "all",
  onViewChange,
  focusBundleId,
  onFocused,
  hasMoreTopics,
  onMoreReels,
  onToggleMuted,
  onOpenLibrary,
  onUpload,
}) {
  const [activeId, setActiveId] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [insightKind, setInsightKind] = useState("all");
  const containerRef = useRef(null);

  const insights = useMemo(() => collectInsights(items), [items]);
  const flaggedItems = useMemo(
    () =>
      items.filter((item) =>
        (item.faux_comments || []).some((fc) => fc.kind === "contradiction" || fc.kind === "gap"),
      ),
    [items],
  );
  const visibleItems = view === "flagged" ? flaggedItems : items;
  const filteredInsights = useMemo(
    () => (insightKind === "all" ? insights : insights.filter((ins) => ins.kind === insightKind)),
    [insights, insightKind],
  );
  const stats = useMemo(() => computeCacheStats(library, items), [library, items]);

  useEffect(() => {
    if (!visibleItems.length) return;
    setActiveId((current) =>
      current && visibleItems.some((item) => item.bundle_id === current) ? current : visibleItems[0].bundle_id,
    );
  }, [visibleItems]);

  useEffect(() => {
    if (view === "insights") return;
    const root = containerRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActiveId(entry.target.dataset.id);
        }
      },
      { root, threshold: 0.6 },
    );
    const observeAll = () => {
      root.querySelectorAll(".reel[data-id]").forEach((element) => observer.observe(element));
    };
    observeAll();
    const mutation = new MutationObserver(observeAll);
    mutation.observe(root, { childList: true });
    return () => {
      mutation.disconnect();
      observer.disconnect();
    };
  }, [visibleItems, view]);

  useEffect(() => {
    if (!focusBundleId || view === "insights") return;
    const root = containerRef.current;
    const target = root?.querySelector(`.reel[data-id="${focusBundleId}"]`);
    if (target) {
      target.scrollIntoView({ behavior: "instant" });
      setActiveId(focusBundleId);
      onFocused?.();
    }
  }, [focusBundleId, view, onFocused, visibleItems]);

  useEffect(() => {
    const index = visibleItems.findIndex((item) => item.bundle_id === activeId);
    if (index >= 0 && visibleItems[index + 1]) prefetchBundle(visibleItems[index + 1].bundle_id);
  }, [activeId, visibleItems]);

  const jumpToReel = (bundleId) => {
    onViewChange?.("all");
    setActiveId(bundleId);
    requestAnimationFrame(() => {
      const target = containerRef.current?.querySelector(`.reel[data-id="${bundleId}"]`);
      if (target) target.scrollIntoView({ behavior: "instant" });
    });
  };

  if (loading) {
    return (
      <div className="feed">
        <div className="reel reel-loading"><div className="spinner" /></div>
      </div>
    );
  }

  if (!items.length) {
    const isWorking = library?.status === "processing" || library?.status === "generating";
    if (isWorking) {
      return (
        <div className="empty-screen">
          <span className="ai-orb big" />
          <h1>Savant is reading your library</h1>
          <p>{progress?.stage || "Mapping topics across your entire book (0 RAG)..."}</p>
          {progress?.detail && <p className="small">{progress.detail}</p>}
          <div className="pipeline-bar indeterminate" style={{ width: "min(280px, 80%)", marginTop: 6 }}>
            <span />
          </div>
          {onOpenLibrary && (
            <button className="primary" onClick={onOpenLibrary} style={{ marginTop: 8 }}>
              Watch live progress
            </button>
          )}
        </div>
      );
    }
    return (
      <div className="empty-screen">
        <h1>Your feed is empty</h1>
        <p>Upload textbooks, slides, or notes—Savant holds your entire library in memory and turns topics into entertaining reels.</p>
        <button className="primary" onClick={onUpload}>Upload documents</button>
      </div>
    );
  }

  const triggerMore = async () => {
    if (loadingMore || !onMoreReels) return;
    setLoadingMore(true);
    try {
      await onMoreReels();
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="feed-shell">
      <header className="feed-hud">
        <div className="hud-pill" title="Whole-library Savant context & KV-cache usage">
          <span className="hud-dot" />
          <span className="hud-text">{formatContextFlex(library, items)}</span>
          <span className="hud-bar"><span style={{ width: `${stats.contextPct}%` }} /></span>
        </div>
        <div className="hud-tabs" role="tablist" aria-label="Feed filters">
          <button
            className={`hud-tab ${view === "all" ? "active" : ""}`}
            onClick={() => onViewChange?.("all")}
          >
            Reels ({items.length})
          </button>
          <button
            className={`hud-tab ${view === "flagged" ? "active" : ""}`}
            onClick={() => onViewChange?.("flagged")}
          >
            Contradictions &amp; Gaps ({flaggedItems.length})
          </button>
          <button
            className={`hud-tab ${view === "insights" ? "active" : ""}`}
            onClick={() => onViewChange?.("insights")}
          >
            Insights Board ({insights.length})
          </button>
        </div>
      </header>

      {view === "insights" ? (
        <div className="screen-scroll insights-board">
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

          {!filteredInsights.length ? (
            <div className="empty-screen small">
              <p className="muted">No cross-library findings of this type yet.</p>
            </div>
          ) : (
            <div className="insight-cards">
              {filteredInsights.map((ins, idx) => (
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
                    <button className="hud-jump" onClick={() => jumpToReel(ins.bundleId)}>
                      Watch reel →
                    </button>
                  </footer>
                </article>
              ))}
            </div>
          )}
        </div>
      ) : !visibleItems.length ? (
        <div className="empty-screen">
          <h2>No contradiction/gap reels yet</h2>
          <p>Switch back to all reels or inspect every cross-source note in the Insights Board.</p>
          <button className="primary" onClick={() => onViewChange?.("all")}>Show all reels</button>
        </div>
      ) : (
        <div className="feed" ref={containerRef}>
          {visibleItems.map((item) => (
            <ReelCard
              key={item.bundle_id}
              item={item}
              active={item.bundle_id === activeId}
              muted={muted}
              onToggleMuted={onToggleMuted}
            />
          ))}
          {hasMoreTopics && view === "all" && (
            <section className="reel empty-screen">
              <h2>More topics ready in your library</h2>
              <p>Generate the next 4 teaching reels from your roadmap.</p>
              <button className="primary" onClick={triggerMore} disabled={loadingMore}>
                {loadingMore ? "Queuing..." : "Generate next 4 reels"}
              </button>
            </section>
          )}
          <button className="upload-fab" onClick={onUpload} aria-label="Upload documents">
            <Icon name="plus" />
          </button>
        </div>
      )}
    </div>
  );
}
