import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import Icon from "./Icons";

export default function ScenePlayer({ bundle, bundleId, active, muted }) {
  const [sceneIndex, setSceneIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const iframeRef = useRef(null);
  const audioRef = useRef(null);
  const fillRef = useRef(null);
  const elapsed = useRef(0);
  const rafRef = useRef(0);
  const total = bundle.scenes.length;
  const scene = bundle.scenes[sceneIndex];
  const continuous = Boolean(bundle.html);
  const beatStart = continuous
    ? (typeof scene?.start === "number"
      ? scene.start
      : bundle.scenes.slice(0, sceneIndex).reduce((sum, item) => sum + Math.max(1, Number(item.duration) || 10), 0))
    : 0;

  useEffect(() => {
    setSceneIndex(0);
    elapsed.current = 0;
  }, [bundleId]);

  useEffect(() => {
    elapsed.current = 0;
    if (fillRef.current) fillRef.current.style.width = "0%";
    if (audioRef.current) audioRef.current.src = api.audioUrl(bundleId, sceneIndex);
  }, [bundleId, sceneIndex]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (active && playing && !muted) audio.play().catch(() => {});
    else audio.pause();
  }, [active, playing, muted, sceneIndex]);

  useEffect(() => {
    if (!active || !playing || !scene) return;
    let last = performance.now();
    const tick = (now) => {
      elapsed.current += (now - last) / 1000;
      last = now;
      const duration = Math.max(1, Number(scene.duration) || 10);
      if (elapsed.current >= duration) {
        elapsed.current = 0;
        setSceneIndex((index) => (index + 1) % total);
        return;
      }
      iframeRef.current?.contentWindow?.postMessage({ type: "seek", time: beatStart + elapsed.current }, "*");
      if (fillRef.current) fillRef.current.style.width = `${Math.min(100, (elapsed.current / duration) * 100)}%`;
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [active, playing, scene, total, beatStart]);

  const seekCurrent = () => {
    iframeRef.current?.contentWindow?.postMessage({ type: "seek", time: beatStart + elapsed.current }, "*");
  };

  return (
    <div className="scene-player" onClick={() => setPlaying((value) => !value)}>
      <div className="progress-bars">
        {bundle.scenes.map((item, index) => (
          <span key={index} className={`progress-seg ${index < sceneIndex ? "done" : ""}`}>
            {index === sceneIndex && <span className="progress-fill" ref={fillRef} />}
          </span>
        ))}
      </div>
      <iframe
        ref={iframeRef}
        className="scene-frame"
        title={continuous ? bundle.title : `scene ${sceneIndex + 1}`}
        sandbox="allow-scripts"
        srcDoc={continuous ? bundle.html : (scene?.html || "")}
        onLoad={seekCurrent}
      />
      <audio ref={audioRef} preload="auto" />
      {!playing && (
        <div className="play-indicator">
          <Icon name="play" size={38} filled />
        </div>
      )}
      <p className="caption">{scene?.narration}</p>
    </div>
  );
}
