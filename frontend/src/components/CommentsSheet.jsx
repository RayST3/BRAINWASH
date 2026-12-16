import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { usageLabel } from "../utils";

export default function CommentsSheet({ bundleId, onClose, onCountChange }) {
  const [comments, setComments] = useState([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    api.comments(bundleId)
      .then((data) => {
        if (!cancelled) setComments(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [bundleId]);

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
        onCountChange?.(next.length);
        return next;
      });
      setQuestion("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet comments-sheet" onClick={(event) => event.stopPropagation()}>
        <header className="sheet-header">
          <h2>{comments.length} doubts</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close comments">x</button>
        </header>
        <div className="comments-list" ref={listRef}>
          {comments.length === 0 && (
            <p className="muted">
              Ask a doubt - Savant answers from your whole document pack, not just this reel.
            </p>
          )}
          {comments.map((comment, index) => (
            <article className="comment" key={index}>
              <p className="comment-q">{comment.question}</p>
              <p className="comment-a">{comment.answer}</p>
              {comment.usage && <span className="usage-pill">{usageLabel(comment.usage)}</span>}
            </article>
          ))}
          {busy && <div className="typing">Savant is reading your pack...</div>}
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
