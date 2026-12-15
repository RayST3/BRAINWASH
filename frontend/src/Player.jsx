import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import NarratorRig from "./components/NarratorRig.jsx";

function formatTokenCount(n) {
  if (!n || n <= 0) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

const Scene = forwardRef(function Scene(
  {
    sessionId,
    turnIndex,
    sceneIndex,
    scene,
    playing,
    setPlaying,
    onEnd,
    finished,
    onReplay,
    label,
    interrupted,
    thinking,
    questionText,
    statusText,
    connections,
    showConnections,
    onSelectCitation,
    cursorOffset,
    onTimeChange,
  },
  ref,
) {
  const frame = useRef(null);
  const sound = useRef(null);
  const position = useRef(0);
  const silentStart = useRef(null);
  const audioStarted = useRef(false);
  const analyserRef = useRef(null);
  const audioCtxRef = useRef(null);
  const dataArrayRef = useRef(null);

  const [ready, setReady] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [silent, setSilent] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [displayTime, setDisplayTime] = useState(0);
  const [amplitude, setAmplitude] = useState(0);

  function currentTime() {
    if (silent && silentStart.current !== null) {
      return Math.min(scene.duration, position.current + (performance.now() - silentStart.current) / 1000);
    }
    const audio = sound.current;
    if (audioStarted.current && audio && Number.isFinite(audio.currentTime)) {
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : scene.duration;
      return Math.min(scene.duration, (audio.currentTime * scene.duration) / duration);
    }
    return position.current;
  }

  function seek(time) {
    frame.current?.contentWindow?.postMessage({ type: "seek", time }, "*");
  }

  function sampleAmplitude(time) {
    if (analyserRef.current && dataArrayRef.current && !silent) {
      analyserRef.current.getByteTimeDomainData(dataArrayRef.current);
      let sum = 0;
      const arr = dataArrayRef.current;
      for (let i = 0; i < arr.length; i += 1) {
        const v = (arr[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / arr.length);
      return Math.min(1, rms * 3.8);
    }
    // Smooth speech cadence fallback when silent or Web Audio is unavailable.
    return 0.18 + Math.abs(Math.sin(time * 9.4) * Math.cos(time * 4.1)) * 0.68;
  }

  function attachAnalyser(audio) {
    if (analyserRef.current || typeof window === "undefined") return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || typeof audio.addEventListener !== "function") return;
    try {
      const ctx = new Ctx();
      const source = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      dataArrayRef.current = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      // Fallback to cadence lip-sync if media element audio capture is unsupported.
    }
  }

  function applySeek(targetTime) {
    const clamped = Math.max(0, Math.min(scene.duration, targetTime));
    position.current = clamped;
    if (silent && playing) {
      silentStart.current = performance.now();
    }
    const audio = sound.current;
    if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
      try {
        audio.currentTime = (clamped / scene.duration) * audio.duration;
      } catch {
        // Ignore seek failures before metadata loads.
      }
    }
    seek(clamped);
    setDisplayTime(clamped);
    onTimeChange?.(clamped);
  }

  useImperativeHandle(ref, () => ({
    pause() {
      const time = currentTime();
      position.current = time;
      silentStart.current = null;
      audioStarted.current = false;
      sound.current?.pause();
      seek(time);
      setDisplayTime(time);
      setAmplitude(0);
      setPlaying(false);
      return time;
    },
    seekTo: applySeek,
  }));

  useEffect(() => {
    const audio = new Audio(`/api/sessions/${sessionId}/turns/${turnIndex}/scenes/${sceneIndex}/audio`);
    audio.preload = "auto";
    sound.current = audio;
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      sound.current = null;
      analyserRef.current = null;
      dataArrayRef.current = null;
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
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
      setDisplayTime(time);
      setAmplitude(sampleAmplitude(time));
      onTimeChange?.(time);
      if (silent && time >= scene.duration) {
        position.current = scene.duration;
        silentStart.current = null;
        setAmplitude(0);
        onEnd();
      } else {
        animation = requestAnimationFrame(tick);
      }
    }

    function fail() {
      if (!active) return;
      setWaiting(false);
      setAudioError("Kokoro narration could not play. Retry or play silently with captions.");
      setAmplitude(0);
      setPlaying(false);
    }

    if (silent) {
      silentStart.current = performance.now();
      animation = requestAnimationFrame(tick);
    } else {
      setWaiting(true);
      attachAnalyser(audio);
      if (audioCtxRef.current?.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
      audio.onended = () => {
        position.current = scene.duration;
        audioStarted.current = false;
        setDisplayTime(scene.duration);
        setAmplitude(0);
        seek(scene.duration);
        onEnd();
      };
      audio.onerror = fail;
      audio
        .play()
        .then(() => {
          if (!active) {
            audio.pause();
            return;
          }
          audioStarted.current = true;
          setWaiting(false);
          animation = requestAnimationFrame(tick);
        })
        .catch(fail);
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
      setAmplitude(0);
      setWaiting(false);
    };
  }, [playing, ready, silent, scene.duration, onEnd, setPlaying]);

  function toggle() {
    if (audioError && sound.current) sound.current.load();
    setAudioError("");
    setPlaying(!playing);
  }

  function handleScrub(event) {
    applySeek(Number(event.target.value));
  }

  const progressPct = scene.duration > 0 ? Math.min(100, (displayTime / scene.duration) * 100) : 0;

  return (
    <>
      <div className={`stage-viewport ${interrupted || thinking ? "dimmed" : ""}`}>
        <iframe
          ref={frame}
          title={`${label} animation`}
          sandbox="allow-scripts"
          srcDoc={scene.html}
          onLoad={() => {
            setReady(true);
            seek(position.current);
          }}
        />
        <NarratorRig
          speaking={playing && ready && !waiting}
          amplitude={amplitude}
          interrupted={interrupted}
          thinking={thinking}
          questionText={questionText}
          statusText={statusText}
          connections={connections}
          showConnections={showConnections}
          citations={scene.citations || []}
          onSelectCitation={onSelectCitation}
          onNarratorClick={finished ? onReplay : toggle}
          cursorOffset={cursorOffset}
        />
      </div>

      <div className="transport-bar">
        <button
          type="button"
          className="transport-btn primary"
          onClick={finished ? onReplay : toggle}
        >
          {finished ? "Replay" : playing ? "Pause" : "Play"}
        </button>

        <div className="scrubber-wrap">
          <div className="scrubber-track">
            <div className="scrubber-fill" style={{ width: `${progressPct}%` }} />
            <input
              type="range"
              min="0"
              max={scene.duration}
              step="0.05"
              value={displayTime}
              onChange={handleScrub}
              aria-label="Scene timeline scrubber"
              className="scrubber-input"
            />
          </div>
          <span className="time-readout">
            {displayTime.toFixed(1)}s / {Number(scene.duration).toFixed(1)}s
          </span>
        </div>

        <button
          type="button"
          className={`transport-btn ghost ${silent ? "active" : ""}`}
          onClick={() => {
            setAudioError("");
            setSilent(!silent);
          }}
          title="Toggle silent captions mode"
        >
          {silent ? "Silent" : "Kokoro Audio"}
        </button>
      </div>

      <p className="caption" aria-live="polite">
        {scene.narration}
      </p>

      <div className="stage-status-row">
        {!ready && (
          <p role="status" className="mini-status">
            Preparing animation...
          </p>
        )}
        {waiting && (
          <p role="status" className="mini-status">
            Preparing Kokoro narration...
          </p>
        )}
        {audioError && (
          <div className="error inline-error" role="alert">
            <span>{audioError}</span>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setAudioError("");
                setSilent(true);
                setPlaying(true);
              }}
            >
              Play silently
            </button>
          </div>
        )}
      </div>
    </>
  );
});

const Player = forwardRef(function Player(
  {
    sessionId,
    turnIndex,
    turn,
    playing,
    setPlaying,
    label,
    interrupted = false,
    thinking = false,
    questionText = "",
    statusText = "",
    showConnections = false,
    onToggleConnections,
    onSelectCitation,
    onActiveSceneChange,
    cursorOffset = { x: 0, y: 0 },
  },
  ref,
) {
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const [replay, setReplay] = useState(0);
  const sceneRef = useRef(null);

  useEffect(() => {
    setIndex(0);
    setFinished(false);
  }, [turnIndex, sessionId]);

  useEffect(() => {
    onActiveSceneChange?.(index, turn.scenes[index]);
    if (
      playing
      && index + 1 < turn.scenes.length
      && typeof navigator !== "undefined"
      && !/jsdom/i.test(navigator.userAgent || "")
    ) {
      fetch(`/api/sessions/${sessionId}/turns/${turnIndex}/scenes/${index + 1}/audio`).catch(() => {});
    }
  }, [index, turn, onActiveSceneChange, playing, sessionId, turnIndex]);

  const onEnd = useMemo(
    () => () => {
      if (index + 1 < turn.scenes.length) setIndex(index + 1);
      else {
        setFinished(true);
        setPlaying(false);
      }
    },
    [index, turn.scenes.length, setPlaying],
  );

  useImperativeHandle(
    ref,
    () => ({
      pause() {
        return { scene_index: index, scene_time: sceneRef.current?.pause() ?? 0 };
      },
    }),
    [index],
  );

  if (!turn.scenes[index]?.html) {
    return (
      <p className="error" role="alert">
        This older SVG session cannot be played in the HTML player. Create a new explainer.
      </p>
    );
  }

  const usage = turn.usage;
  const formattedIn = formatTokenCount(usage?.input_tokens);
  const cachedPct =
    usage?.input_tokens > 0 && usage?.cached_tokens != null
      ? Math.round((usage.cached_tokens / usage.input_tokens) * 100)
      : null;

  return (
    <section className="player reactive-card" aria-label={label}>
      <div className="stage-topbar">
        <div className="stage-title-group">
          <p className="eyebrow">{label}</p>
          <h2>{turn.title}</h2>
        </div>

        <div className="stage-controls-group">
          <span className="token-badge" title="Savant context & prompt cache usage">
            <span className="token-dot" aria-hidden="true" />
            {formattedIn
              ? `${formattedIn} tokens${cachedPct !== null ? ` • ${cachedPct}% cached` : ""}`
              : "Savant Cached Context"}
          </span>

          <button
            type="button"
            className={`context-toggle ${showConnections ? "active" : ""}`}
            onClick={onToggleConnections}
          >
            Show cross-chapter connections
          </button>

          <span className="scene-count">
            Scene {index + 1} / {turn.scenes.length}
          </span>
        </div>
      </div>

      {turn.scenes.length > 1 && (
        <div className="chapter-strip" role="tablist" aria-label="Scene chapters">
          {turn.scenes.map((sc, idx) => (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={idx === index}
              title={sc.narration}
              className={`chapter-pill ${idx === index ? "active" : ""}`}
              onClick={() => {
                setFinished(false);
                setIndex(idx);
              }}
            >
              <span>Scene {idx + 1}</span>
              <small>{Number(sc.duration).toFixed(0)}s</small>
            </button>
          ))}
        </div>
      )}

      <Scene
        key={`${index}-${replay}`}
        ref={sceneRef}
        sessionId={sessionId}
        turnIndex={turnIndex}
        sceneIndex={index}
        scene={turn.scenes[index]}
        playing={playing}
        setPlaying={setPlaying}
        onEnd={onEnd}
        finished={finished}
        label={label}
        interrupted={interrupted}
        thinking={thinking}
        questionText={questionText}
        statusText={statusText}
        connections={turn.connections || []}
        showConnections={showConnections}
        onSelectCitation={onSelectCitation}
        cursorOffset={cursorOffset}
        onReplay={() => {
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
