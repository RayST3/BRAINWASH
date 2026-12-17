import { computeCacheStats, formatContextFlex, formatCount } from "../utils";

export default function Profile({ feed, library, skills }) {
  const styles = new Set(feed.map((item) => item.skill));
  const docs = library?.documents || [];
  const topics = library?.topics || [];
  const stats = computeCacheStats(library, feed);

  return (
    <div className="screen-scroll">
      <header className="screen-header"><h1>You</h1></header>

      <section className="profile-card">
        <div className="avatar">B</div>
        <div>
          <h2>{library?.title || "BRAINWASH learner"}</h2>
          <p className="muted">{formatContextFlex(library, feed)}</p>
        </div>
      </section>

      <section className="stats-grid">
        <div className="stat"><strong>{docs.length}</strong><span>Documents</span></div>
        <div className="stat"><strong>{topics.length}</strong><span>Topics</span></div>
        <div className="stat"><strong>{feed.length}</strong><span>Reels</span></div>
        <div className="stat stat-wide"><span>Context in memory</span><strong>{formatCount(stats.libraryTokens)} / 4.0M</strong></div>
        <div className="stat"><strong>{stats.cachePct}%</strong><span>KV-cache hit rate</span></div>
        <div className="stat" style={{ gridColumn: "span 2" }}><strong>{formatCount(stats.cachedTokens)}</strong><span>Cached tokens saved</span></div>
      </section>

      <section className="panel">
        <h2>4.0M Context &amp; Prefix Cache</h2>
        <p className="muted" style={{ margin: "0 0 8px" }}>
          {formatContextFlex(library, feed)} · {styles.size} styles seen
        </p>
        <div className="context-meter big">
          <span style={{ width: `${stats.contextPct}%` }} />
        </div>
      </section>

      <section className="panel">
        <h2>Animation styles</h2>
        <div className="chips">
          {skills.map((skill) => (
            <span key={skill.id} className={`chip ${styles.has(skill.id) ? "seen" : ""}`}>
              {skill.label}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}
