import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { usageLabel } from "../utils";
import Icon from "./Icons";
import MarkdownText from "./MarkdownText";

export default function DmChat({ threadId, onBack }) {
  const [thread, setThread] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [error, setError] = useState("");
  const listRef = useRef(null);

  useEffect(() => {
    api.dm(threadId).then(setThread).catch((err) => setError(err.message));
  }, [threadId]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [thread?.messages?.length, streamText, busy]);

  const send = async (event) => {
    event.preventDefault();
    const question = text.trim();
    if (!question || busy) return;
    setText("");
    setBusy(true);
    setStreamText("");
    setError("");
    setThread((current) => ({
      ...current,
      messages: [...(current.messages || []), { role: "user", text: question }],
    }));
    try {
      let accumulated = "";
      const done = await api.sendDmStream(threadId, question, {
        onDelta: (delta) => {
          accumulated += delta;
          setStreamText(accumulated);
        },
      });
      const reply = done?.message || {};
      setThread((current) => ({
        ...current,
        messages: [
          ...(current.messages || []),
          { role: "assistant", text: reply.answer || accumulated, usage: reply.usage },
        ],
      }));
      setStreamText("");
    } catch (err) {
      setStreamText("");
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dm-chat">
      <header className="chat-header">
        <button className="icon-btn" onClick={onBack} aria-label="Back"><Icon name="back" /></button>
        <div className="chat-title">
          <span className="avatar small">S</span>
          <div>
            <strong>Savant</strong>
            <span className="muted small">reads all your documents</span>
          </div>
        </div>
      </header>

      <div className="chat-list" ref={listRef}>
        {(thread?.messages || []).map((message, index) => (
          <div key={index} className={`bubble-row ${message.role}`}>
            <div className="bubble">
              {message.role === "assistant" ? <MarkdownText text={message.text} /> : <p>{message.text}</p>}
              {message.usage && <span className="usage-pill">{usageLabel(message.usage)}</span>}
            </div>
          </div>
        ))}
        {busy && (
          <div className="bubble-row assistant">
            <div className="bubble typing">
              {streamText ? <MarkdownText text={`${streamText} ▍`} /> : "Savant is reading your library..."}
            </div>
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </div>

      <form className="chat-form" onSubmit={send}>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Message Savant"
          maxLength={4000}
        />
        <button type="submit" disabled={busy || !text.trim()} aria-label="Send">
          <Icon name="send" size={18} />
        </button>
      </form>
    </div>
  );
}
