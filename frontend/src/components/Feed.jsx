import { useEffect, useRef, useState } from "react";
import { prefetchBundle } from "../api";
import Icon from "./Icons";
import ReelCard from "./ReelCard";

export default function Feed({ items, loading, muted, onToggleMuted, onUpload }) {
  const [activeId, setActiveId] = useState(null);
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
    root.querySelectorAll(".reel").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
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
        <p>Upload a semester pack - textbooks, slides, past exams - and Savant cross-examines it into reels.</p>
        <button className="primary" onClick={onUpload}>Upload documents</button>
      </div>
    );
  }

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
      <button className="upload-fab" onClick={onUpload} aria-label="Upload documents">
        <Icon name="plus" />
      </button>
    </div>
  );
}
