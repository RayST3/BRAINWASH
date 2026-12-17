import { useEffect, useRef, useState } from "react";
import { prefetchBundle } from "../api";
import Icon from "./Icons";
import ReelCard from "./ReelCard";

export default function Feed({
  items,
  library,
  progress = {},
  loading,
  muted,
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
  const containerRef = useRef(null);

  useEffect(() => {
    if (!items.length) return;
    setActiveId((current) =>
      current && items.some((item) => item.bundle_id === current) ? current : items[0].bundle_id,
    );
  }, [items]);

  useEffect(() => {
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
  }, [items]);

  useEffect(() => {
    if (!focusBundleId) return;
    const root = containerRef.current;
    const target = root?.querySelector(`.reel[data-id="${focusBundleId}"]`);
    if (target) {
      target.scrollIntoView({ behavior: "instant" });
      setActiveId(focusBundleId);
      onFocused?.();
    }
  }, [focusBundleId, onFocused, items]);

  useEffect(() => {
    const index = items.findIndex((item) => item.bundle_id === activeId);
    if (index >= 0 && items[index + 1]) prefetchBundle(items[index + 1].bundle_id);
  }, [activeId, items]);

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
    <div className="feed" ref={containerRef}>
      {items.map((item) => (
        <ReelCard
          key={item.bundle_id}
          item={item}
          active={item.bundle_id === activeId}
          muted={muted}
          onToggleMuted={onToggleMuted}
        />
      ))}
      {hasMoreTopics && (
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
  );
}
