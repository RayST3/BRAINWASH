import { useEffect, useMemo, useRef } from "react";

function formatBytes(bytes) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sectionScore(section, citations, activeContextText = "") {
  const hay = `${section.title} ${section.preview}`.toLowerCase();
  let score = 0;
  for (const cit of citations || []) {
    const terms = `${cit.label || ""} ${cit.location || ""} ${cit.excerpt || ""}`
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length >= 4);
    for (const term of terms.slice(0, 8)) {
      if (hay.includes(term)) score += 1;
    }
  }
  if (activeContextText) {
    const contextTerms = activeContextText
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length >= 5);
    for (const term of contextTerms.slice(0, 12)) {
      if (hay.includes(term)) score += 0.5;
    }
  }
  return Math.min(1, score / 4);
}

export default function SourceMinimap({
  session,
  source,
  activeScene,
  activeChapter,
  activeCitationIndex,
  onSelectCitation,
  showConnections,
  connections = [],
}) {
  const sectionRefs = useRef([]);
  const citations = activeScene?.citations || [];
  const contextText = `${activeChapter?.title || ""} ${activeChapter?.scope || ""} ${activeScene?.narration || ""}`.trim();

  const radarSections = useMemo(() => {
    const list = source?.sections || [];
    return list.map((sec) => ({
      ...sec,
      heat: sectionScore(sec, citations, contextText),
    }));
  }, [source?.sections, citations, contextText]);

  const matchedSectionIndex = useMemo(() => {
    if (activeCitationIndex == null || !citations[activeCitationIndex] || !radarSections.length) {
      return null;
    }
    const cit = citations[activeCitationIndex];
    let bestIdx = null;
    let bestScore = 0;
    radarSections.forEach((sec, idx) => {
      const score = sectionScore(sec, [cit]);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }, [activeCitationIndex, citations, radarSections]);

  useEffect(() => {
    if (matchedSectionIndex != null && sectionRefs.current[matchedSectionIndex]) {
      sectionRefs.current[matchedSectionIndex].scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [matchedSectionIndex]);

  return (
    <section className="source-minimap reactive-card" aria-label="Source and citation minimap">
      <div className="minimap-header">
        <div>
          <p className="eyebrow">Source & Citations</p>
          <h2 title={session.filename}>{session.filename}</h2>
        </div>
        <div className="minimap-badges">
          <span className="badge">{session.style}</span>
          {source?.size_bytes > 0 && <span className="badge muted">{formatBytes(source.size_bytes)}</span>}
        </div>
      </div>

      {activeChapter && (
        <div className="chapter-scope-card">
          <p className="strip-label">Active Chapter Scope</p>
          <strong>{activeChapter.title}</strong>
          <p>{activeChapter.scope}</p>
        </div>
      )}

      {citations.length > 0 && (
        <div className="citation-strip">
          <p className="strip-label">Active Frame Citations</p>
          <div className="citation-chips">
            {citations.map((cit, idx) => (
              <button
                key={`${cit.label}-${idx}`}
                type="button"
                className={`citation-chip ${activeCitationIndex === idx ? "active" : ""}`}
                onClick={() => onSelectCitation?.(cit, idx)}
                title={cit.excerpt}
              >
                <span className="chip-dot" />
                <span className="chip-loc">{cit.location || `Ref ${idx + 1}`}</span>
                <span className="chip-title">{cit.label}</span>
              </button>
            ))}
          </div>
          {activeCitationIndex != null && citations[activeCitationIndex]?.excerpt && (
            <blockquote className="citation-quote">
              “{citations[activeCitationIndex].excerpt}”
            </blockquote>
          )}
        </div>
      )}

      {showConnections && connections.length > 0 && (
        <div className="connection-list">
          <p className="strip-label">Cross-Chapter Dependencies</p>
          {connections.map((conn, idx) => (
            <div key={idx} className="connection-item">
              <span className="conn-node">{conn.from_label}</span>
              <span className="conn-arrow">→</span>
              <span className="conn-node">{conn.to_label}</span>
              <small>{conn.relation}</small>
            </div>
          ))}
        </div>
      )}

      <div className="radar-layout">
        <div className="dependency-radar" title="Cross-Document Dependency Radar">
          <span className="radar-cap">Radar</span>
          <div className="radar-bars">
            {(radarSections.length
              ? radarSections
              : Array.from({ length: 12 }, (_, idx) => ({
                  index: idx,
                  heat: activeScene ? (idx % 3 === 1 ? 0.65 : 0.15) : 0.12,
                }))
            ).map((sec, idx) => (
              <button
                key={sec.index ?? idx}
                type="button"
                className={`radar-cell ${matchedSectionIndex === idx ? "focused" : ""}`}
                style={{
                  "--heat": sec.heat,
                  opacity: 0.28 + sec.heat * 0.72,
                }}
                title={sec.title ? `${sec.title} (L${sec.start_line}-${sec.end_line})` : `Segment ${idx + 1}`}
                onClick={() => sectionRefs.current[idx]?.scrollIntoView({ behavior: "smooth", block: "start" })}
              />
            ))}
          </div>
        </div>

        <div className="source-body">
          {source?.kind === "text" && radarSections.length > 0 && (
            <div className="source-sections">
              {radarSections.map((sec, idx) => (
                <article
                  key={sec.index}
                  ref={(el) => { sectionRefs.current[idx] = el; }}
                  className={`source-section ${sec.heat > 0.25 ? "cited" : ""} ${matchedSectionIndex === idx ? "focused" : ""}`}
                >
                  <header>
                    <strong>{sec.title}</strong>
                    <span>L{sec.start_line}–{sec.end_line}</span>
                  </header>
                  <pre>{sec.preview}</pre>
                </article>
              ))}
            </div>
          )}

          {source?.kind === "pdf" && source.raw_url && (
            <iframe
              className="source-pdf-frame"
              title="Uploaded PDF source"
              src={`${source.raw_url}#toolbar=0&navpanes=0`}
            />
          )}

          {source?.kind === "image" && source.raw_url && (
            <div className="source-image-wrap">
              <img src={source.raw_url} alt={session.filename} />
            </div>
          )}

          {(!source || !source.available || source.kind === "binary" || (source.kind === "text" && radarSections.length === 0)) && (
            <div className="source-placeholder">
              <p className="hint">
                {activeScene?.narration
                  ? "Dependency radar highlights active source concepts as the Living Canvas plays."
                  : "Upload or select a chapter to inspect source sections and live dependency radar."}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
