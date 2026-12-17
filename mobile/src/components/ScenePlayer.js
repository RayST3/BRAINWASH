import { preload, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import {
  api,
  getVendorScript,
  inlineAnimationScripts,
  referencedVendorScripts,
  resolveAnimationAssetUrls,
} from "../api/client";
import { getApiBaseUrl } from "../api/config";
import { COLORS, FONTS } from "../theme";
import Icon from "./Icons";

function injectFitStage(html) {
  if (!html) return html;
  const script = `<script>(function(){window.addEventListener("error",function(e){try{if(window.ReactNativeWebView){window.ReactNativeWebView.postMessage(JSON.stringify({type:"wv-error",message:String(e.message||"JS error")}));}}catch(_){}});function fit(){if(!document.body)return;var vw=window.innerWidth,vh=window.innerHeight;if(!vw||!vh)return;for(var i=0;i<document.body.children.length;i++){var el=document.body.children[i];if(el.tagName==="SCRIPT"||el.tagName==="STYLE"||el.tagName==="SVG"||el.tagName==="CANVAS")continue;var w=el.offsetWidth,h=el.offsetHeight;if(w>vw+4||h>vh+4){var s=Math.min(vw/w,vh/h);el.dataset.savantScaled="1";el.style.position="fixed";el.style.top="50%";el.style.left="50%";el.style.transformOrigin="center center";el.style.transform="translate(-50%,-50%) scale("+s+")";}else if(el.dataset.savantScaled){delete el.dataset.savantScaled;el.style.position="";el.style.top="";el.style.left="";el.style.transformOrigin="";el.style.transform="";}}}if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",fit);else fit();window.addEventListener("load",fit);window.addEventListener("resize",fit);})();</script>`;
  return html.includes("</body>") ? html.replace("</body>", `${script}</body>`) : `${html}${script}`;
}

export default function ScenePlayer({ bundle, bundleId, active, muted }) {
  const [sceneIndex, setSceneIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [stageBox, setStageBox] = useState({ width: 0, height: 0 });
  const [vendorScripts, setVendorScripts] = useState({});
  const [scriptsReady, setScriptsReady] = useState(false);
  const [webCrashCount, setWebCrashCount] = useState(0);
  const [webError, setWebError] = useState("");
  const webViewRef = useRef(null);
  const fillRef = useRef(null);
  const elapsed = useRef(0);
  const rafRef = useRef(0);
  const lastInjectMs = useRef(0);

  const scenes = bundle?.scenes || [];
  const total = Math.max(1, scenes.length);
  const scene = scenes[sceneIndex];
  const continuous = Boolean(bundle?.html);
  const beatStart = continuous
    ? typeof scene?.start === "number"
      ? scene.start
      : scenes
          .slice(0, sceneIndex)
          .reduce((sum, item) => sum + Math.max(1, Number(item.duration) || 10), 0)
    : 0;

  const audioUri = active ? api.audioUrl(bundleId, sceneIndex) : null;
  const player = useAudioPlayer(audioUri, { downloadFirst: true, updateInterval: 200 });
  const audioStatus = useAudioPlayerStatus(player);
  const prevAudioKeyRef = useRef("");

  useEffect(() => {
    if (!active || total <= 1) return;
    const nextIdx = (sceneIndex + 1) % total;
    preload(api.audioUrl(bundleId, nextIdx)).catch(() => {});
  }, [active, bundleId, sceneIndex, total]);

  useEffect(() => {
    setSceneIndex(0);
    setPlaying(true);
    setWebError("");
    elapsed.current = 0;
  }, [bundleId]);

  useEffect(() => {
    elapsed.current = 0;
    fillRef.current?.setNativeProps?.({ style: { width: "0%" } });
  }, [bundleId, sceneIndex]);

  useEffect(() => {
    if (!player) return;
    let cancelled = false;
    const audioKey = `${bundleId}:${sceneIndex}`;
    const switchedSource = prevAudioKeyRef.current !== audioKey;

    try {
      player.muted = Boolean(muted);
      if (!active || !playing) {
        player.pause();
        return undefined;
      }
      if (!audioStatus?.isLoaded) return undefined;

      const target = Math.max(0, elapsed.current);
      const dur = Number(audioStatus?.duration) || 0;
      if (dur > 0 && target >= dur - 0.1) {
        player.pause();
        prevAudioKeyRef.current = audioKey;
        return undefined;
      }

      const drift = Math.abs((Number(audioStatus?.currentTime) || 0) - target);
      if (switchedSource || drift > 0.25) {
        prevAudioKeyRef.current = audioKey;
        player
          .seekTo(target)
          .then(() => {
            if (!cancelled && active && playing) {
              player.muted = Boolean(muted);
              player.play();
            }
          })
          .catch(() => {});
      } else {
        prevAudioKeyRef.current = audioKey;
        if (!audioStatus.playing) player.play();
      }
    } catch {
      // ignore player state race while switching sources
    }
    return () => {
      cancelled = true;
    };
  }, [player, audioStatus?.isLoaded, active, playing, muted, sceneIndex, bundleId]);

  const sendSeek = (timeSec) => {
    const t = Number(timeSec).toFixed(3);
    webViewRef.current?.injectJavaScript(
      `if(typeof window.renderAt==="function"){window.renderAt(${t});}else{window.postMessage({type:"seek",time:${t}},"*");}true;`,
    );
  };

  useEffect(() => {
    if (!active || !playing || !scene) return;
    let last = Date.now();
    lastInjectMs.current = 0;

    const tick = () => {
      const now = Date.now();
      elapsed.current += (now - last) / 1000;
      last = now;
      const duration = Math.max(1, Number(scene.duration) || 10);
      if (elapsed.current >= duration) {
        elapsed.current = 0;
        setSceneIndex((index) => (index + 1) % total);
        return;
      }
      if (now - lastInjectMs.current >= 32) {
        lastInjectMs.current = now;
        sendSeek(beatStart + elapsed.current);
        const pct = Math.min(100, (elapsed.current / duration) * 100);
        fillRef.current?.setNativeProps?.({ style: { width: `${pct.toFixed(1)}%` } });
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [active, playing, scene, total, beatStart]);

  const rawHtml = continuous ? bundle?.html : scene?.html || "";

  useEffect(() => {
    let cancelled = false;
    const needed = referencedVendorScripts(rawHtml);
    if (!needed.length) {
      setVendorScripts({});
      setScriptsReady(true);
      return;
    }
    setScriptsReady(false);
    Promise.all(needed.map(async (name) => [name, await getVendorScript(name)]))
      .then((pairs) => {
        if (cancelled) return;
        setVendorScripts(Object.fromEntries(pairs));
        setScriptsReady(true);
      })
      .catch(() => {
        if (!cancelled) setScriptsReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [rawHtml]);

  const frameHtml = useMemo(() => {
    if (!rawHtml || !scriptsReady) return "";
    const inlined = inlineAnimationScripts(rawHtml, vendorScripts);
    return injectFitStage(resolveAnimationAssetUrls(inlined, getApiBaseUrl()));
  }, [rawHtml, scriptsReady, vendorScripts]);

  const readySize = stageBox.width > 0 && stageBox.height > 0;

  return (
    <View
      style={styles.player}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        if (width > 0 && height > 0) setStageBox({ width, height });
      }}
    >
      <View pointerEvents="none" style={styles.stageMask}>
        {active && readySize && Boolean(frameHtml) && (
          <WebView
            ref={webViewRef}
            key={`${bundleId}-${continuous ? "full" : sceneIndex}-${webCrashCount}`}
            source={{ html: frameHtml, baseUrl: `${getApiBaseUrl()}/` }}
            originWhitelist={["*"]}
            containerStyle={{ width: stageBox.width, height: stageBox.height, flex: 0 }}
            style={{ width: stageBox.width, height: stageBox.height, flex: 0, backgroundColor: "transparent" }}
            scrollEnabled={false}
            bounces={false}
            showsHorizontalScrollIndicator={false}
            showsVerticalScrollIndicator={false}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            mixedContentMode="compatibility"
            onMessage={(event) => {
              try {
                const payload = JSON.parse(event.nativeEvent.data);
                if (payload?.type === "wv-error" && payload?.message) setWebError(payload.message);
              } catch {
                // ignore non-JSON messages
              }
            }}
            onError={(event) => setWebError(event.nativeEvent?.description || "WebView failed")}
            onRenderProcessGone={() => setWebCrashCount((c) => c + 1)}
            onContentProcessDidTerminate={() => setWebCrashCount((c) => c + 1)}
            onLoad={() => sendSeek(beatStart + elapsed.current)}
            onLoadEnd={() => {
              sendSeek(beatStart + elapsed.current);
              requestAnimationFrame(() => sendSeek(beatStart + elapsed.current));
            }}
          />
        )}
      </View>

      {Boolean(webError) && (
        <View pointerEvents="none" style={styles.webErrorBox}>
          <Text style={styles.webErrorText}>{webError}</Text>
        </View>
      )}

      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => setPlaying((value) => !value)}
        accessibilityRole="button"
        accessibilityLabel={playing ? "Pause reel" : "Play reel"}
      />

      <View pointerEvents="none" style={styles.progressBars}>
        {scenes.map((_, index) => (
          <View
            key={index}
            style={[styles.progressSeg, index < sceneIndex && styles.progressSegDone]}
          >
            {index === sceneIndex && <View ref={fillRef} style={styles.progressFill} />}
          </View>
        ))}
      </View>

      {!playing && (
        <View pointerEvents="none" style={styles.playIndicator}>
          <View style={styles.playCircle}>
            <Icon name="play" size={32} color={COLORS.accent} filled />
          </View>
        </View>
      )}

      {Boolean(scene?.narration) && (
        <View pointerEvents="none" style={styles.captionWrap}>
          <Text style={styles.caption}>{scene.narration}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  player: {
    flex: 1,
    backgroundColor: COLORS.bg,
    overflow: "hidden",
  },
  stageMask: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: COLORS.bg,
    overflow: "hidden",
  },
  webview: {
    flex: 1,
    backgroundColor: "transparent",
  },
  webErrorBox: {
    position: "absolute",
    top: 110,
    left: 14,
    right: 76,
    backgroundColor: "rgba(255,69,58,0.85)",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    zIndex: 8,
  },
  webErrorText: {
    color: "#FFFFFF",
    fontFamily: FONTS.medium,
    fontSize: 11.5,
  },
  progressBars: {
    position: "absolute",
    top: 10,
    left: 12,
    right: 12,
    flexDirection: "row",
    gap: 4,
    zIndex: 5,
  },
  progressSeg: {
    flex: 1,
    height: 3,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.22)",
    overflow: "hidden",
  },
  progressSegDone: {
    backgroundColor: COLORS.accent,
  },
  progressFill: {
    height: "100%",
    width: "0%",
    backgroundColor: COLORS.accent,
    borderRadius: 999,
  },
  playIndicator: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 6,
  },
  playCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "rgba(0,0,0,0.68)",
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    alignItems: "center",
    justifyContent: "center",
    paddingLeft: 4,
  },
  captionWrap: {
    position: "absolute",
    left: 14,
    right: 76,
    bottom: 20,
    zIndex: 5,
  },
  caption: {
    color: "rgba(245, 245, 247, 0.96)",
    fontFamily: FONTS.medium,
    fontSize: 13.5,
    lineHeight: 19,
    textShadowColor: "rgba(0,0,0,0.92)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6,
  },
});
