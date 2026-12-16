import { useEffect, useState } from "react";
import { api } from "../api";
import DmChat from "./DmChat";
import Icon from "./Icons";

export default function Dms() {
  const [threads, setThreads] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState("");

  const load = () => api.dms().then(setThreads).catch((err) => setError(err.message));

  useEffect(() => {
    load();
  }, []);

  const newChat = async () => {
    try {
      const thread = await api.createDm();
      setThreads((current) => [thread, ...current]);
      setOpenId(thread.id);
    } catch (err) {
      setError(err.message);
    }
  };

  if (openId) {
    return (
      <DmChat
        threadId={openId}
        onBack={() => {
          setOpenId(null);
          load();
        }}
      />
    );
  }

  return (
    <div className="screen-scroll">
      <header className="screen-header">
        <h1>DMs</h1>
        <button className="icon-btn" onClick={newChat} aria-label="New chat"><Icon name="plus" /></button>
      </header>

      {error && <p className="error">{error}</p>}

      {threads.length === 0 ? (
        <div className="empty-screen small">
          <p>Ask Savant anything about all your documents.</p>
          <button className="primary" onClick={newChat}>Start a chat</button>
        </div>
      ) : (
        <ul className="dm-list">
          {threads.map((thread) => (
            <li key={thread.id}>
              <button className="dm-row" onClick={() => setOpenId(thread.id)}>
                <span className="avatar small">S</span>
                <span className="dm-body">
                  <strong>{thread.title}</strong>
                  <span className="muted">{thread.last_message || "New conversation"}</span>
                </span>
                <span className="muted small">{new Date(thread.updated_at).toLocaleDateString()}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
