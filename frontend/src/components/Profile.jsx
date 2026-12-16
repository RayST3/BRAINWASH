import { formatCount } from "../utils";

export default function Profile({ feed, packs, skills }) {
  const styles = new Set(feed.map((item) => item.skill));
  const tokens = packs.reduce((sum, pack) => sum + (pack.corpus?.tokens || 0), 0);
  const biggest = packs.reduce((max, pack) => Math.max(max, pack.corpus?.tokens || 0), 0);

  return (
    <div className="screen-scroll">
      <header className="screen-header"><h1>You</h1></header>

      <section className="profile-card">
        <div className="avatar">S</div>
        <div>
          <h2>Savant learner</h2>
          <p className="muted">Personal feed · no retrieval</p>
        </div>
      </section>

      <section className="stats-grid">
        <div className="stat"><strong>{packs.length}</strong><span>packs</span></div>
        <div className="stat"><strong>{feed.length}</strong><span>reels</span></div>
        <div className="stat"><strong>{styles.size}</strong><span>styles seen</span></div>
        <div className="stat"><strong>{formatCount(tokens)}</strong><span>tokens in library</span></div>
      </section>

      <section className="panel">
        <h2>Context</h2>
        <p className="muted">
          {formatCount(tokens)} tokens across your packs · largest pack {formatCount(biggest)} tokens · 0 RAG
        </p>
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
