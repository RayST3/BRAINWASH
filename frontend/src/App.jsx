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

const EVENT_TYPES = new Set(["pack_progress", "reel_ready", "reel_failed", "insights_ready", "pack_ready", "pack_failed"]);

export default function App() {
  const [tab, setTab] = useState("feed");
  const [feed, setFeed] = useState([]);
  const [packs, setPacks] = useState([]);
  const [packProgress, setPackProgress] = useState({});
  const [skills, setSkills] = useState([]);
  const [muted, setMuted] = useState(true);
  const [loading, setLoading] = useState(true);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [error, setError] = useState("");
  const refreshTimer = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const [feedData, packData] = await Promise.all([api.feed(), api.packs()]);
      setFeed(feedData);
      setPacks(packData);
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
        if (event.type === "pack_progress" && event.pack_id) {
          setPackProgress((current) => ({ ...current, [event.pack_id]: event.stage }));
          return;
        }
        if ((event.type === "pack_ready" || event.type === "pack_failed") && event.pack_id) {
          setPackProgress((current) => {
            const next = { ...current };
            delete next[event.pack_id];
            return next;
          });
        }
        clearTimeout(refreshTimer.current);
        refreshTimer.current = setTimeout(refresh, 900);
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

  return (
    <div className="app">
      <main className="screen">
        {tab === "feed" && (
          <Feed
            items={feed}
            loading={loading}
            muted={muted}
            onToggleMuted={() => setMuted((value) => !value)}
            onUpload={() => setUploadOpen(true)}
          />
        )}
        {tab === "dms" && <Dms />}
        {tab === "library" && <Library packs={packs} progress={packProgress} onRefresh={refresh} onUpload={() => setUploadOpen(true)} />}
        {tab === "you" && <Profile feed={feed} packs={packs} skills={skills} />}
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
