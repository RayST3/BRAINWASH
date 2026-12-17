import { useCallback, useEffect, useRef, useState } from "react";
import { api, subscribeEvents } from "./api";
import Dms from "./components/Dms";
import Feed from "./components/Feed";
import Icon from "./components/Icons";
import Library from "./components/Library";
import Profile from "./components/Profile";
import UploadSheet from "./components/UploadSheet";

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
  "library_ready",
  "library_failed",
]);

const EMPTY_PROGRESS = { phase: "", stage: "", detail: "" };

export default function App() {
  const [tab, setTab] = useState("feed");
  const [feed, setFeed] = useState([]);
  const [library, setLibrary] = useState(null);
  const [libraryProgress, setLibraryProgress] = useState(EMPTY_PROGRESS);
  const [pipelineStartedAt, setPipelineStartedAt] = useState(0);
  const [reelStages, setReelStages] = useState({});
  const [skills, setSkills] = useState([]);
  const [muted, setMuted] = useState(true);
  const [loading, setLoading] = useState(true);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [focusBundleId, setFocusBundleId] = useState("");
  const [feedView, setFeedView] = useState("all");
  const [error, setError] = useState("");
  const refreshTimer = useRef(0);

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
    refresh();
    api.skills().then(setSkills).catch(() => {});
  }, [refresh]);

  useEffect(
    () =>
      subscribeEvents((event) => {
        if (!EVENT_TYPES.has(event.type)) return;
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
        if (event.type === "reel_ready" || event.type === "reel_failed") {
          setReelStages((prev) => {
            const next = { ...prev };
            delete next[event.topic_id];
            return next;
          });
        }
        if (event.type === "library_ready" || event.type === "library_failed") {
          setLibraryProgress(EMPTY_PROGRESS);
          setPipelineStartedAt(0);
          setReelStages({});
        }
        clearTimeout(refreshTimer.current);
        refreshTimer.current = setTimeout(refresh, 700);
      }),
    [refresh],
  );

  const tabItems = (items) =>
    items.map((item) => (
      <button
        key={item.id}
        className={`tab ${tab === item.id ? "active" : ""}`}
        onClick={() => setTab(item.id)}
      >
        <Icon name={item.icon} />
        <span>{item.label}</span>
      </button>
    ));

  const hasPendingTopics = Boolean(library?.topics?.some((topic) => topic.status === "pending"));

  return (
    <div className="app">
      <main className="screen">
        {tab === "feed" && (
          <Feed
            items={feed}
            library={library}
            progress={libraryProgress}
            loading={loading}
            muted={muted}
            view={feedView}
            onViewChange={setFeedView}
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
        )}
        {tab === "dms" && <Dms />}
        {tab === "library" && (
          <Library
            library={library}
            feed={feed}
            progress={libraryProgress}
            startedAt={pipelineStartedAt}
            reelStages={reelStages}
            onRefresh={refresh}
            onOpenInsights={() => {
              setFeedView("insights");
              setTab("feed");
            }}
            onJumpToReel={(bundleId) => {
              setFeedView("all");
              setFocusBundleId(bundleId);
              setTab("feed");
            }}
            onUpload={() => setUploadOpen(true)}
          />
        )}
        {tab === "you" && <Profile feed={feed} library={library} skills={skills} />}
        {error && <div className="toast">{error}</div>}
      </main>

      <nav className="tabbar">
        {tabItems(TABS.slice(0, 2))}
        <button className="tab plus" onClick={() => setUploadOpen(true)} aria-label="Upload documents">
          <span className="plus-circle"><Icon name="plus" size={18} /></span>
        </button>
        {tabItems(TABS.slice(2))}
      </nav>

      {uploadOpen && (
        <UploadSheet
          onClose={() => setUploadOpen(false)}
          onDone={() => {
            setUploadOpen(false);
            refresh();
            setTab("library");
          }}
        />
      )}
    </div>
  );
}
