import { useEffect, useState } from "react";
import { api, getBundle } from "../api";
import { formatCount, kindLabel, titleCase, usageLabel } from "../utils";
import CommentsSheet from "./CommentsSheet";
import Icon from "./Icons";
import ScenePlayer from "./ScenePlayer";

export default function ReelCard({ item, active, muted, onToggleMuted }) {
  const [bundle, setBundle] = useState(null);
  const [error, setError] = useState("");
  const [liked, setLiked] = useState(Boolean(item.likes));
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentCount, setCommentCount] = useState(item.comment_count || 0);
  const [receiptsOpen, setReceiptsOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getBundle(item.bundle_id)
      .then((data) => {
        if (cancelled) return;
        setBundle(data);
        setCommentCount((data.comments || []).length);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [item.bundle_id]);

  const toggleLike = async () => {
    setLiked((value) => !value);
    try {
      const result = await api.likeBundle(item.bundle_id);
      setLiked(result.liked);
    } catch {
      setLiked((value) => !value);
    }
  };

  if (error) {
    return (
      <section className="reel reel-error">
        <p>{error}</p>
      </section>
    );
  }

  if (!bundle) {
    return (
      <section className="reel reel-loading">
        <div className="spinner" />
      </section>
    );
  }

  return (
    <section className="reel" data-id={item.bundle_id}>
      <ScenePlayer
        bundle={bundle}
        bundleId={item.bundle_id}
        active={active && !commentsOpen}
        muted={muted}
      />

      <div className="reel-top">
        <span className={`kind-badge kind-${bundle.insight_kind}`}>{kindLabel(bundle.insight_kind)}</span>
        {bundle.skill && <span className="pack-chip">{titleCase(bundle.skill)}</span>}
        <span className="pack-chip">{bundle.pack_title}</span>
      </div>

      <div className="reel-title">
        <h2>{bundle.title}</h2>
        <span className="scale-line">
          {formatCount(bundle.pack_tokens)} tokens · {bundle.pack_sources} sources · 1 pass · 0 RAG
        </span>
      </div>

      <aside className="rail">
        <button className={`rail-btn ${liked ? "liked" : ""}`} onClick={toggleLike} aria-label="Like">
          <Icon name="heart" filled={liked} />
          <span>{liked ? 1 : 0}</span>
        </button>
        <button className="rail-btn" onClick={() => setCommentsOpen(true)} aria-label="Comments">
          <Icon name="comment" />
          <span>{commentCount}</span>
        </button>
        <button className="rail-btn" onClick={onToggleMuted} aria-label="Sound">
          <Icon name={muted ? "mute" : "volume"} />
          <span>{muted ? "Off" : "On"}</span>
        </button>
        <button className="rail-btn" onClick={() => setReceiptsOpen((value) => !value)} aria-label="Receipts">
          <Icon name="doc" />
          <span>{bundle.receipts?.length || 0}</span>
        </button>
      </aside>

      {receiptsOpen && (
        <div className="receipts-panel">
          <header>
            <h3>Receipts</h3>
            <button className="icon-btn" onClick={() => setReceiptsOpen(false)} aria-label="Close receipts">x</button>
          </header>
          {bundle.summary && <p className="muted" style={{ marginTop: 0 }}>{bundle.summary}</p>}
          {(bundle.receipts || []).map((receipt, index) => (
            <figure key={index}>
              <figcaption>{receipt.source} · {receipt.location}</figcaption>
              <blockquote>{receipt.quote}</blockquote>
            </figure>
          ))}
          {bundle.usage && <p className="usage-line">{usageLabel(bundle.usage)}</p>}
        </div>
      )}

      {commentsOpen && (
        <CommentsSheet
          bundleId={item.bundle_id}
          onClose={() => setCommentsOpen(false)}
          onCountChange={setCommentCount}
        />
      )}
    </section>
  );
}
