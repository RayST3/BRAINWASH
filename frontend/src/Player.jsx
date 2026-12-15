import { useEffect, useRef, useState } from "react";

function frameDocument(svg) {
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html,body{margin:0;width:100%;height:100%;background:#fff}svg{width:100%;height:100%}</style></head><body>${svg}</body></html>`;
}

export default function Player({ turn, playing, setPlaying, label }) {
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const frame = useRef(null);
  const svg = turn.scenes[index].svg;

  function setAnimationState(run) {
    const root = frame.current?.contentDocument?.querySelector("svg");
    if (run) root?.unpauseAnimations?.();
    else root?.pauseAnimations?.();
  }

  useEffect(() => {
    setAnimationState(playing);
    if (!playing || finished) return undefined;
    let active = true;
    let timer;
    const advance = () => {
      if (!active) return;
      if (index + 1 < turn.scenes.length) setIndex(index + 1);
      else {
        setFinished(true);
        setPlaying(false);
      }
    };
    const narration = turn.scenes[index].narration;
    const speech = window.speechSynthesis;
    if (speech && typeof window.SpeechSynthesisUtterance === "function") {
      const utterance = new window.SpeechSynthesisUtterance(narration);
      utterance.onend = advance;
      utterance.onerror = () => {
        if (active) timer = window.setTimeout(advance, Math.max(3000, narration.split(/\s+/).length * 400));
      };
      speech.cancel();
      speech.speak(utterance);
    } else {
      timer = window.setTimeout(advance, Math.max(3000, narration.split(/\s+/).length * 400));
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
      speech?.cancel();
    };
  }, [index, playing, finished, turn, setPlaying]);

  function toggle() {
    if (finished) {
      setIndex(0);
      setFinished(false);
      setPlaying(true);
    } else setPlaying(!playing);
  }

  return (
    <section className="player" aria-label={label}>
      <div className="player-head">
        <div><p className="eyebrow">{label}</p><h2>{turn.title}</h2></div>
        <span className="scene-count">Scene {index + 1} / {turn.scenes.length}</span>
      </div>
      <iframe
        ref={frame}
        title={`${label} animation`}
        sandbox="allow-same-origin"
        srcDoc={frameDocument(svg)}
        onLoad={() => setAnimationState(playing && !finished)}
      />
      <p className="caption" aria-live="polite">{turn.scenes[index].narration}</p>
      <button type="button" className="secondary" onClick={toggle}>
        {finished ? "Replay" : playing ? "Pause" : "Play"}
      </button>
    </section>
  );
}
