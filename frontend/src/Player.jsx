import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
const Scene = forwardRef(function Scene({ sessionId, turnIndex, sceneIndex, scene, playing, setPlaying, onEnd, finished, onReplay, label }, ref) {
  const frame = useRef(null);
  const sound = useRef(null);
  const position = useRef(0);
  const silentStart = useRef(null);
  const audioStarted = useRef(false);
  const [ready, setReady] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [silent, setSilent] = useState(false);
  const [audioError, setAudioError] = useState("");

  function currentTime() {
    if (silent && silentStart.current !== null) {
      return Math.min(scene.duration, position.current + (performance.now() - silentStart.current) / 1000);
    }
    const audio = sound.current;
    if (audioStarted.current && audio && Number.isFinite(audio.currentTime)) {
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : scene.duration;
      return Math.min(scene.duration, audio.currentTime * scene.duration / duration);
    }
    return position.current;
  }

  function seek(time) {
    frame.current?.contentWindow?.postMessage({ type: "seek", time }, "*");
  }

  useImperativeHandle(ref, () => ({
    pause() {
      const time = currentTime();
      position.current = time;
      silentStart.current = null;
      audioStarted.current = false;
      sound.current?.pause();
      seek(time);
      setPlaying(false);
      return time;
    },
  }));

  useEffect(() => {
    const audio = new Audio(`/api/sessions/${sessionId}/turns/${turnIndex}/scenes/${sceneIndex}/audio`);
    audio.preload = "none";
    sound.current = audio;
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      sound.current = null;
    };
  }, [sessionId, turnIndex, sceneIndex]);

  useEffect(() => {
    if (!playing || !ready) return undefined;
    const audio = sound.current;
    let active = true;
    let animation;
    function tick() {
      if (!active) return;
      const time = currentTime();
      seek(time);
      if (silent && time >= scene.duration) {
        position.current = scene.duration;
        silentStart.current = null;
        onEnd();
      } else {
        animation = requestAnimationFrame(tick);
      }
    }
    function fail() {
      if (!active) return;
      setWaiting(false);
      setAudioError("Kokoro narration could not play. Retry or play silently with captions.");
      setPlaying(false);
    }
    if (silent) {
      silentStart.current = performance.now();
      animation = requestAnimationFrame(tick);
    } else {
      setWaiting(true);
      audio.onended = () => {
        position.current = scene.duration;
        audioStarted.current = false;
        seek(scene.duration);
        onEnd();
      };
      audio.onerror = fail;
      audio.play().then(() => {
        if (!active) {
          audio.pause();
          return;
        }
        audioStarted.current = true;
        setWaiting(false);
        animation = requestAnimationFrame(tick);
      }).catch(fail);
    }
    return () => {
      position.current = currentTime();
      silentStart.current = null;
      audioStarted.current = false;
      active = false;
      cancelAnimationFrame(animation);
      audio.pause();
      audio.onended = null;
      audio.onerror = null;
      setWaiting(false);
    };
  }, [playing, ready, silent, scene.duration, onEnd, setPlaying]);

  function toggle() {
    if (audioError && sound.current) sound.current.load();
    setAudioError("");
    setPlaying(!playing);
  }

  return <>
    <iframe ref={frame} title={`${label} animation`} sandbox="allow-scripts" srcDoc={scene.html} onLoad={() => {
      setReady(true);
      seek(position.current);
    }} />
    <p className="caption" aria-live="polite">{scene.narration}</p>
    {!ready && <p role="status">Preparing animation...</p>}
    {waiting && <p role="status">Preparing Kokoro narration...</p>}
    {audioError && <p className="error" role="alert">{audioError}</p>}
    <button type="button" className="secondary" onClick={finished ? onReplay : toggle}>
      {finished ? "Replay" : playing ? "Pause" : "Play"}
    </button>
    {audioError && <button type="button" className="secondary" onClick={() => {
      setAudioError("");
      setSilent(true);
      setPlaying(true);
    }}>Play silently</button>}
  </>;
});

const Player = forwardRef(function Player({ sessionId, turnIndex, turn, playing, setPlaying, label }, ref) {
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const [replay, setReplay] = useState(0);
  const sceneRef = useRef(null);
  const onEnd = useMemo(() => () => {
    if (index + 1 < turn.scenes.length) setIndex(index + 1);
    else {
      setFinished(true);
      setPlaying(false);
    }
  }, [index, turn.scenes.length, setPlaying]);

  useImperativeHandle(ref, () => ({
    pause() {
      return { scene_index: index, scene_time: sceneRef.current?.pause() ?? 0 };
    },
  }), [index]);

  if (!turn.scenes[index]?.html) {
    return <p className="error" role="alert">This older SVG session cannot be played in the HTML player. Create a new explainer.</p>;
  }
  return (
    <section className="player" aria-label={label}>
      <div className="player-head">
        <div><p className="eyebrow">{label}</p><h2>{turn.title}</h2></div>
        <span className="scene-count">Scene {index + 1} / {turn.scenes.length}</span>
      </div>
      <Scene
        key={`${index}-${replay}`} ref={sceneRef} sessionId={sessionId} turnIndex={turnIndex}
        sceneIndex={index} scene={turn.scenes[index]} playing={playing} setPlaying={setPlaying}
        onEnd={onEnd} finished={finished} label={label} onReplay={() => {
          setIndex(0);
          setReplay(replay + 1);
          setFinished(false);
          setPlaying(true);
        }}
      />
    </section>
  );
});

export default Player;
