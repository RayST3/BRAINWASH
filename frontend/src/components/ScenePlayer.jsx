import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import Icon from "./Icons";

export default function ScenePlayer({ bundle, bundleId, active, muted }) {
  const [sceneIndex, setSceneIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [readySize, setReadySize] = useState(false);
  const containerRef = useRef(null);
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
    const el = containerRef.current;
    if (!el || !active) {
      setReadySize(false);
      return;
    }
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setReadySize(true);
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      setReadySize(true);
      return;
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active]);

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
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ type: "seek", time: beatStart + elapsed.current }, "*");
    requestAnimationFrame(() => {
      iframeRef.current?.contentWindow?.postMessage({ type: "seek", time: beatStart + elapsed.current }, "*");
    });
  };

  const frameHtml = continuous ? bundle.html : (scene?.html || "");

  return (
    <div ref={containerRef} className="scene-player" onClick={() => setPlaying((value) => !value)}>
      <div className="progress-bars">
        {bundle.scenes.map((item, index) => (
          <span key={index} className={`progress-seg ${index < sceneIndex ? "done" : ""}`}>
            {index === sceneIndex && <span className="progress-fill" ref={fillRef} />}
          </span>
        ))}
      </div>
      {active && readySize && (
        <iframe
          key={`${bundleId}-${continuous ? "full" : sceneIndex}`}
          ref={iframeRef}
          className="scene-frame"
          title={continuous ? bundle.title : `scene ${sceneIndex + 1}`}
          sandbox="allow-scripts allow-same-origin"
          srcDoc={frameHtml}
          onLoad={seekCurrent}
        />
      )}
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
