import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { kindLabel, usageLabel } from "../utils";
import MarkdownText from "./MarkdownText";

export default function CommentsSheet({ bundleId, onClose, onCountChange }) {
  const [fauxComments, setFauxComments] = useState([]);
  const [comments, setComments] = useState([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    api.comments(bundleId)
      .then((data) => {
        if (cancelled) return;
        const faux = data.faux_comments || [];
        const user = data.comments || [];
        setFauxComments(faux);
        setComments(user);
        onCountChange?.(faux.length + user.length);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [bundleId, onCountChange]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [comments.length, busy]);

  const submit = async (event) => {
    event.preventDefault();
    if (!question.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const comment = await api.ask(bundleId, question.trim());
      setComments((current) => {
        const next = [...current, comment];
        onCountChange?.(fauxComments.length + next.length);
        return next;
      });
      setQuestion("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const totalCount = fauxComments.length + comments.length;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet comments-sheet" onClick={(event) => event.stopPropagation()}>
        <header className="sheet-header">
          <h2>{totalCount} comments & doubts</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close comments">x</button>
        </header>
        <div className="comments-list" ref={listRef}>
          {fauxComments.map((comment, index) => (
            <article className="comment" key={`faux-${index}`}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <strong style={{ fontSize: 12 }}>{comment.author}</strong>
                <span className={`kind-badge kind-${comment.kind}`}>{kindLabel(comment.kind)}</span>
              </div>
              <MarkdownText text={comment.text} className="comment-a" />
              {(comment.receipts || []).map((receipt, ri) => (
                <p key={ri} className="muted small" style={{ margin: "4px 0 0" }}>
                  {receipt.source} · {receipt.location}: “{receipt.quote}”
                </p>
              ))}
            </article>
          ))}
          {comments.length === 0 && (
            <p className="muted">
              Ask a doubt - Savant answers from your whole library, not just this reel.
            </p>
          )}
          {comments.map((comment, index) => (
            <article className="comment" key={`user-${index}`}>
              <p className="comment-q">{comment.question}</p>
              <MarkdownText text={comment.answer} className="comment-a" />
              {comment.usage && <span className="usage-pill">{usageLabel(comment.usage)}</span>}
            </article>
          ))}
          {busy && <div className="typing">Savant is reading your library...</div>}
        </div>
        {error && <p className="error">{error}</p>}
        <form className="comment-form" onSubmit={submit}>
          <input
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Ask a doubt about this reel..."
            maxLength={2000}
          />
          <button type="submit" disabled={busy || !question.trim()} aria-label="Send">
            Ask
          </button>
        </form>
      </div>
    </div>
  );
}
