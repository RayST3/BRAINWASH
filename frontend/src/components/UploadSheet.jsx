import { useState } from "react";
import { api } from "../api";

export default function UploadSheet({ onClose, onDone }) {
  const [files, setFiles] = useState([]);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!files.length && !url.trim()) {
      setError("Pick files or paste a URL");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (files.length) await api.upload(files);
      if (url.trim()) await api.uploadUrl(url.trim());
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form className="sheet" onClick={(event) => event.stopPropagation()} onSubmit={submit}>
        <header className="sheet-header">
          <h2>Add to library</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close upload">x</button>
        </header>

        <label className="dropzone">
          <input
            type="file"
            multiple
            accept=".pdf,.txt,.md,.csv,.tsv,.json,.jsonl,.xml,.png,.jpg,.jpeg,.webp"
            onChange={(event) => setFiles(Array.from(event.target.files || []))}
          />
          <span className="dropzone-title">
            {files.length ? `${files.length} file${files.length === 1 ? "" : "s"} selected` : "Choose documents"}
          </span>
          <span className="muted">PDF, text, Markdown, JSON, XML, images - up to 50 MiB each</span>
        </label>

        {files.length > 0 && (
          <ul className="file-list">
            {files.map((file) => (
              <li key={file.name}>
                <span>{file.name}</span>
                <span className="muted">{Math.max(1, Math.round(file.size / 1024))} KB</span>
              </li>
            ))}
          </ul>
        )}

        <div className="divider"><span>or</span></div>

        <input
          className="text-input"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="GitHub repository or website URL"
        />

        {error && <p className="error">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? "Adding..." : "Add to library"}
        </button>
      </form>
    </div>
  );
}
