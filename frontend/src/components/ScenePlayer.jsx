import { useEffect, useRef, useState } from "react";
import { api, resolveAnimationAssetUrls } from "../api";
import Icon from "./Icons";

export default function ScenePlayer({ bundle, bundleId, active, muted }) {
  const [sceneIndex, setSceneIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [stageBox, setStageBox] = useState({ width: 0, height: 0 });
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
      setStageBox({ width: 0, height: 0 });
      return;
    }
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setStageBox({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      setStageBox({ width: 520, height: 920 });
      return;
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active]);

  const readySize = stageBox.width > 0 && stageBox.height > 0;
  const MIN_STAGE_W = 540;
  const stageScale = readySize && stageBox.width < MIN_STAGE_W ? stageBox.width / MIN_STAGE_W : 1;
  const frameStyle =
    stageScale < 1
      ? {
          width: `${MIN_STAGE_W}px`,
          height: `${Math.round(stageBox.height / stageScale)}px`,
          transform: `scale(${stageScale})`,
          transformOrigin: "top left",
        }
      : undefined;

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

  const withFitStage = (html) => {
    if (!html) return html;
    const script = `<script>(function(){function fit(){if(!document.body)return;var vw=window.innerWidth,vh=window.innerHeight;if(!vw||!vh)return;for(var i=0;i<document.body.children.length;i++){var el=document.body.children[i];if(el.tagName==="SCRIPT"||el.tagName==="STYLE"||el.tagName==="SVG"||el.tagName==="CANVAS")continue;var w=el.offsetWidth,h=el.offsetHeight;if(w>vw+4||h>vh+4){var s=Math.min(vw/w,vh/h);el.dataset.savantScaled="1";el.style.position="fixed";el.style.top="50%";el.style.left="50%";el.style.transformOrigin="center center";el.style.transform="translate(-50%,-50%) scale("+s+")";}else if(el.dataset.savantScaled){delete el.dataset.savantScaled;el.style.position="";el.style.top="";el.style.left="";el.style.transformOrigin="";el.style.transform="";}}}if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",fit);else fit();window.addEventListener("load",fit);window.addEventListener("resize",fit);})();</script>`;
    return html.includes("</body>") ? html.replace("</body>", `${script}</body>`) : `${html}${script}`;
  };

  const seekCurrent = () => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ type: "seek", time: beatStart + elapsed.current }, "*");
    requestAnimationFrame(() => {
      iframeRef.current?.contentWindow?.postMessage({ type: "seek", time: beatStart + elapsed.current }, "*");
    });
  };

  const frameHtml = withFitStage(resolveAnimationAssetUrls(continuous ? bundle.html : (scene?.html || "")));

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
          style={frameStyle}
          title={continuous ? bundle.title : `scene ${sceneIndex + 1}`}
          sandbox="allow-scripts"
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
