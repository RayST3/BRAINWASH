import { setAudioModeAsync } from "expo-audio";
import { useFonts } from "expo-font";
import * as NavigationBar from "expo-navigation-bar";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Keyboard, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { api, clearBundleCache } from "./src/api/client";
import { loadSavedApiBaseUrl } from "./src/api/config";
import { subscribeEvents } from "./src/api/events";
import Icon from "./src/components/Icons";
import UploadSheet from "./src/components/UploadSheet";
import {
  buildSseNotificationPayload,
  getNotificationsEnabled,
  registerForNotifications,
  sendLocalNotification,
  setNotificationsEnabled,
  subscribeNotificationTaps,
} from "./src/notifications";
import DmsScreen from "./src/screens/DmsScreen";
import FeedScreen from "./src/screens/FeedScreen";
import LibraryScreen from "./src/screens/LibraryScreen";
import ProfileScreen from "./src/screens/ProfileScreen";
import { COLORS, FONTS } from "./src/theme";

const TABS = [
  { id: "feed", label: "Feed", icon: "home" },
  { id: "dms", label: "DMs", icon: "chat" },
  { id: "library", label: "Library", icon: "library" },
  { id: "you", label: "You", icon: "user" },
];

const EVENT_TYPES = new Set([
  "library_uploading",
  "library_progress",
  "curriculum_ready",
  "reel_started",
  "reel_progress",
  "reel_ready",
  "reel_failed",
  "topic_cancelled",
  "generation_stopped",
  "library_ready",
  "library_failed",
  "comment_reply",
  "dm_reply",
]);

const EMPTY_PROGRESS = { phase: "", stage: "", detail: "" };

export default function App() {
  const [fontsLoaded, fontError] = useFonts({
    "Metropolis-Regular": require("./assets/fonts/Metropolis-Regular.otf"),
    "Metropolis-Medium": require("./assets/fonts/Metropolis-Medium.otf"),
    "Metropolis-SemiBold": require("./assets/fonts/Metropolis-SemiBold.otf"),
    "Metropolis-Bold": require("./assets/fonts/Metropolis-Bold.otf"),
    "Metropolis-ExtraBold": require("./assets/fonts/Metropolis-ExtraBold.otf"),
  });

  const [configReady, setConfigReady] = useState(false);
  const [serverEpoch, setServerEpoch] = useState(0);
  const [tab, setTab] = useState("feed");
  const [feed, setFeed] = useState([]);
  const [library, setLibrary] = useState(null);
  const [libraryProgress, setLibraryProgress] = useState(EMPTY_PROGRESS);
  const [pipelineStartedAt, setPipelineStartedAt] = useState(0);
  const [reelStages, setReelStages] = useState({});
  const [skills, setSkills] = useState([]);
  const [muted, setMuted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [focusBundleId, setFocusBundleId] = useState("");
  const [requestedDmId, setRequestedDmId] = useState("");
  const [activeDmId, setActiveDmId] = useState("");
  const [notifyEnabled, setNotifyEnabled] = useState(true);
  const [notifyStatus, setNotifyStatus] = useState(null);
  const [error, setError] = useState("");
  const [kbScreenY, setKbScreenY] = useState(0);
  const refreshTimer = useRef(0);
  const tabRef = useRef(tab);
  const activeDmRef = useRef("");
  const notifyEnabledRef = useRef(true);

  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  useEffect(() => {
    activeDmRef.current = activeDmId;
  }, [activeDmId]);

  useEffect(() => {
    notifyEnabledRef.current = notifyEnabled;
  }, [notifyEnabled]);

  useEffect(() => {
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const s1 = Keyboard.addListener(showEvt, (e) => setKbScreenY(e.endCoordinates?.screenY || 0));
    const s2 = Keyboard.addListener(hideEvt, () => setKbScreenY(0));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    if (Platform.OS === "android") {
      try {
        NavigationBar.setStyle?.("dark");
      } catch {
        // ignore if unsupported on current Android OS / edge-to-edge mode
      }
    }
    loadSavedApiBaseUrl().finally(() => setConfigReady(true));
    getNotificationsEnabled().then(setNotifyEnabled);
  }, []);

  useEffect(() => {
    if (!configReady || !notifyEnabled) return undefined;
    registerForNotifications().then(setNotifyStatus).catch(() => {});
  }, [configReady, notifyEnabled, serverEpoch]);

  useEffect(
    () =>
      subscribeNotificationTaps((data) => {
        if (data?.type === "reel_ready" || data?.type === "comment_reply") {
          if (data.bundle_id) setFocusBundleId(data.bundle_id);
          setTab("feed");
        } else if (data?.type === "dm_reply") {
          if (data.thread_id) setRequestedDmId(data.thread_id);
          setTab("dms");
        } else if (data?.type === "curriculum_ready" || data?.type === "library_ready") {
          setTab("library");
        }
      }),
    [],
  );

  const refresh = useCallback(async () => {
    try {
      const [feedData, libraryData] = await Promise.all([api.feed(), api.library()]);
      setFeed(feedData);
      setLibrary(libraryData);
      const active = libraryData?.status === "processing" || libraryData?.status === "generating";
      if (active) {
        const parsed = libraryData?.started_at ? Date.parse(libraryData.started_at) : NaN;
        setPipelineStartedAt((prev) => (Number.isFinite(parsed) ? parsed : prev || Date.now()));
      } else {
        setPipelineStartedAt(0);
      }
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!configReady) return;
    setLoading(true);
    refresh();
    api.skills().then(setSkills).catch(() => {});
  }, [configReady, serverEpoch, refresh]);

  useEffect(() => {
    if (!configReady) return undefined;
    return subscribeEvents((event) => {
      if (!EVENT_TYPES.has(event.type)) return;
      if (notifyEnabledRef.current) {
        const isViewingSameDm =
          event.type === "dm_reply" &&
          AppState.currentState === "active" &&
          tabRef.current === "dms" &&
          activeDmRef.current === event.thread_id;
        if (!isViewingSameDm) {
          const alert = buildSseNotificationPayload(event);
          if (alert) sendLocalNotification(alert.title, alert.body, alert.data);
        }
      }
      if (event.type === "comment_reply" || event.type === "dm_reply") return;
      if (event.type === "library_uploading" || event.type === "library_progress") {
        setPipelineStartedAt((prev) => prev || Date.now());
        setLibraryProgress((prev) => ({
          phase: event.phase || prev.phase || "prepare",
          stage: event.stage || prev.stage || "Preparing library...",
          detail: event.detail !== undefined ? event.detail : prev.detail,
        }));
        if (event.type === "library_progress") return;
      }
      if (event.type === "reel_started") {
        setPipelineStartedAt((prev) => prev || Date.now());
        setReelStages((prev) => ({
          ...prev,
          [event.topic_id]: { step: "script", stage: "Preparing script...", skill: event.skill || "" },
        }));
        return;
      }
      if (event.type === "reel_progress") {
        setReelStages((prev) => ({
          ...prev,
          [event.topic_id]: {
            ...(prev[event.topic_id] || {}),
            step: event.step || "",
            stage: event.stage || "",
          },
        }));
        return;
      }
      if (event.type === "reel_ready" || event.type === "reel_failed" || event.type === "topic_cancelled") {
        if (event.type === "reel_ready") {
          clearBundleCache(event.bundle_id || event.topic_id);
        }
        setReelStages((prev) => {
          const next = { ...prev };
          delete next[event.topic_id];
          return next;
        });
      }
      if (event.type === "library_ready" || event.type === "library_failed" || event.type === "generation_stopped") {
        setLibraryProgress(EMPTY_PROGRESS);
        setPipelineStartedAt(0);
        setReelStages({});
      }
      clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(refresh, 700);
    });
  }, [configReady, serverEpoch, refresh]);

  if ((!fontsLoaded && !fontError) || !configReady) {
    return (
      <View style={styles.boot}>
        <StatusBar style="light" backgroundColor={COLORS.bg} />
      </View>
    );
  }

  const hasPendingTopics = Boolean(library?.topics?.some((topic) => topic.status === "pending"));
  const keyboardOpen = kbScreenY > 0;

  const renderTab = (item) => {
    const active = tab === item.id;
    return (
      <Pressable key={item.id} style={styles.tabBtn} onPress={() => setTab(item.id)}>
        <Icon name={item.icon} size={20} color={active ? COLORS.accent : COLORS.muted} />
        <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{item.label}</Text>
      </Pressable>
    );
  };

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.app} edges={["top", "bottom"]}>
        <StatusBar style="light" backgroundColor={COLORS.bg} />
        <View style={styles.screen}>
          <View
            style={[styles.tabPane, tab !== "feed" && styles.hiddenPane]}
            pointerEvents={tab === "feed" ? "auto" : "none"}
          >
            <FeedScreen
              items={feed}
              library={library}
              progress={libraryProgress}
              loading={loading}
              muted={muted}
              tabFocused={tab === "feed"}
              focusBundleId={focusBundleId}
              onFocused={() => setFocusBundleId("")}
              hasMoreTopics={hasPendingTopics}
              onMoreReels={async () => {
                await api.moreReels();
                refresh();
              }}
              onToggleMuted={() => setMuted((value) => !value)}
              onOpenLibrary={() => setTab("library")}
              onUpload={() => setUploadOpen(true)}
            />
          </View>
          <View
            style={[styles.tabPane, tab !== "dms" && styles.hiddenPane]}
            pointerEvents={tab === "dms" ? "auto" : "none"}
          >
            <DmsScreen
              kbScreenY={kbScreenY}
              tabFocused={tab === "dms"}
              serverEpoch={serverEpoch}
              requestedThreadId={requestedDmId}
              onRequestedHandled={() => setRequestedDmId("")}
              onActiveThreadChange={setActiveDmId}
            />
          </View>
          {tab === "library" && (
            <LibraryScreen
              library={library}
              feed={feed}
              skills={skills}
              progress={libraryProgress}
              startedAt={pipelineStartedAt}
              reelStages={reelStages}
              onRefresh={refresh}
              onJumpToReel={(bundleId) => {
                setFocusBundleId(bundleId);
                setTab("feed");
              }}
              onUpload={() => setUploadOpen(true)}
            />
          )}
          {tab === "you" && (
            <ProfileScreen
              feed={feed}
              library={library}
              skills={skills}
              onServerChanged={() => setServerEpoch((v) => v + 1)}
              notifyEnabled={notifyEnabled}
              notifyStatus={notifyStatus}
              onToggleNotify={async () => {
                const next = !notifyEnabled;
                setNotifyEnabled(next);
                await setNotificationsEnabled(next);
              }}
              onTestNotify={async () => {
                if (notifyStatus?.mode === "remote") {
                  await api.testPush("BRAINWASH", "Remote push notifications are connected").catch(() => {});
                }
                await sendLocalNotification("BRAINWASH", "Notifications active for reading, reels, comments, and DMs");
              }}
            />
          )}

          {Boolean(error) && (
            <Pressable style={styles.toast} onPress={() => setTab("you")}>
              <Text style={styles.toastText} numberOfLines={2}>
                {error} · Tap to check Server URL
              </Text>
            </Pressable>
          )}
        </View>

        {!keyboardOpen && (
          <View style={styles.tabbar}>
            {TABS.slice(0, 2).map(renderTab)}
            <Pressable
              style={styles.tabBtn}
              onPress={() => setUploadOpen(true)}
              accessibilityLabel="Upload documents"
            >
              <View style={styles.plusCircle}>
                <Icon name="plus" size={18} color={COLORS.accentText} />
              </View>
            </Pressable>
            {TABS.slice(2).map(renderTab)}
          </View>
        )}

        <UploadSheet
          visible={uploadOpen}
          onClose={() => setUploadOpen(false)}
          onDone={() => {
            setUploadOpen(false);
            refresh();
            setTab("library");
          }}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  boot: { flex: 1, backgroundColor: COLORS.bg },
  app: { flex: 1, backgroundColor: COLORS.bg },
  screen: { flex: 1, backgroundColor: COLORS.bg, position: "relative" },
  tabPane: { flex: 1, backgroundColor: COLORS.bg },
  hiddenPane: { display: "none" },
  tabbar: {
    height: 60,
    backgroundColor: COLORS.bg,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
  },
  tabBtn: {
    flex: 1,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  tabLabel: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 10 },
  tabLabelActive: { color: COLORS.accent, fontFamily: FONTS.bold },
  plusCircle: {
    width: 40,
    height: 28,
    borderRadius: 9,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  toast: {
    position: "absolute",
    top: 12,
    left: 14,
    right: 14,
    backgroundColor: "rgba(255,69,58,0.92)",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    zIndex: 30,
  },
  toastText: { color: COLORS.accent, fontFamily: FONTS.semibold, fontSize: 12.5, textAlign: "center" },
});
