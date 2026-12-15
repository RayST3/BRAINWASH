import { useEffect, useRef, useState } from "react";

const STAGES = [
  { id: "uploading", label: "Upload" },
  { id: "processing_file", label: "Index & Cache" },
  { id: "reasoning", label: "Savant Reasoning" },
  { id: "synthesizing", label: "Scene Synthesis" },
  { id: "validating", label: "Verify & Ready" },
];

function stageRank(stage) {
  if (stage === "uploading") return 0;
  if (stage === "processing" || stage === "processing_file" || stage === "waiting") return 1;
  if (stage === "reasoning") return 2;
  if (stage === "synthesizing" || stage === "delta") return 3;
  if (stage === "saving" || stage === "validating") return 4;
  return 2;
}

export default function AgentProgressHUD({ progress, generationStatus = "", liveHtml = [] }) {
  const [traceOpen, setTraceOpen] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const traceRef = useRef(null);

  useEffect(() => {
    if (!progress?.active || !progress.startedAt) {
      return undefined;
    }
    setElapsed((Date.now() - progress.startedAt) / 1000);
    const id = setInterval(() => {
      setElapsed((Date.now() - progress.startedAt) / 1000);
    }, 100);
    return () => clearInterval(id);
  }, [progress?.active, progress?.startedAt]);

  useEffect(() => {
    if (traceOpen && traceRef.current) {
      traceRef.current.scrollTop = traceRef.current.scrollHeight;
    }
  }, [progress?.reasoningText, traceOpen]);

  const hasLiveHtml = liveHtml.some((html) => html != null);
  if (!progress?.active && !generationStatus && !hasLiveHtml) return null;

  const activeIndex = stageRank(progress?.stage);

  return (
    <section className="agent-hud reactive-card" aria-live="polite">
      {progress?.active && <div className="agent-hud-glow" aria-hidden="true" />}
      <div className="agent-hud-head">
        <div className="agent-hud-title">
          {progress?.active && <span className="pulse-orb" aria-hidden="true" />}
          <div>
            <p className="eyebrow">Background Agent Pipeline</p>
            {generationStatus && (
              <p role="status" className="status">
                {generationStatus}
              </p>
            )}
          </div>
        </div>
        <div className="agent-hud-metrics">
          {progress?.active && <span className="metric-pill">{elapsed.toFixed(1)}s</span>}
          {progress?.reasoningChars > 0 && (
            <span className="metric-pill">{Math.max(1, Math.round(progress.reasoningChars / 4))} reason tok</span>
          )}
          {progress?.outputChars > 0 && (
            <span className="metric-pill accent">{(progress.outputChars / 1024).toFixed(1)} KB streamed</span>
          )}
        </div>
      </div>

      {progress?.active && (
        <ol className="pipeline-steps">
          {STAGES.map((step, idx) => {
            const state = idx < activeIndex ? "done" : idx === activeIndex ? "active" : "pending";
            return (
              <li key={step.id} className={`pipeline-step ${state}`}>
                <span className="step-dot" aria-hidden="true" />
                <span>{step.label}</span>
              </li>
            );
          })}
        </ol>
      )}

      {progress?.reasoningText && (
        <div className="reasoning-drawer">
          <button
            type="button"
            className="ghost-link"
            onClick={() => setTraceOpen(!traceOpen)}
          >
            {traceOpen ? "Hide live reasoning trace" : "Show live reasoning trace"}
          </button>
          {traceOpen && (
            <pre ref={traceRef} className="reasoning-stream">
              {progress.reasoningText.slice(-2400)}
            </pre>
          )}
        </div>
      )}

      {hasLiveHtml && (
        <div className="live-html-stream">
          <p className="strip-label">Generated HTML Stream</p>
          {liveHtml.map(
            (html, index) =>
              html != null && (
                <div key={index} className="stream-scene-block">
                  <p className="stream-scene-label">Scene {index + 1}</p>
                  <pre className="stream-code">
                    <code>{html}</code>
                  </pre>
                </div>
              ),
          )}
        </div>
      )}
    </section>
  );
}
