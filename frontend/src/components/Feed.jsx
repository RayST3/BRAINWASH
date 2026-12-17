import { useEffect, useRef, useState } from "react";
import { prefetchBundle } from "../api";
import Icon from "./Icons";
import ReelCard from "./ReelCard";

export default function Feed({ items, loading, muted, hasMoreTopics, onMoreReels, onToggleMuted, onUpload }) {
  const [activeId, setActiveId] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    if (!items.length) return;
    setActiveId((current) => (current && items.some((item) => item.bundle_id === current) ? current : items[0].bundle_id));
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
