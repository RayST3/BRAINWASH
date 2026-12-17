import { formatCount } from "../utils";

export default function Profile({ feed, library, skills }) {
  const styles = new Set(feed.map((item) => item.skill));
  const docs = library?.documents || [];
  const topics = library?.topics || [];
  const tokens = library?.curriculum_usage?.input_tokens || library?.corpus?.tokens || 0;

  return (
    <div className="screen-scroll">
      <header className="screen-header"><h1>You</h1></header>

      <section className="profile-card">
        <div className="avatar">S</div>
        <div>
          <h2>{library?.title || "Savant learner"}</h2>
          <p className="muted">Whole-library memory · 0 RAG</p>
        </div>
      </section>

      <section className="stats-grid">
        <div className="stat"><strong>{docs.length}</strong><span>documents</span></div>
        <div className="stat"><strong>{topics.length}</strong><span>topics</span></div>
        <div className="stat"><strong>{feed.length}</strong><span>reels</span></div>
        <div className="stat"><strong>{formatCount(tokens)}</strong><span>tokens in library</span></div>
      </section>

      <section className="panel">
        <h2>Context</h2>
        <p className="muted">
          {formatCount(tokens)} tokens across {docs.length} source{docs.length === 1 ? "" : "s"} · {styles.size} styles seen · 0 RAG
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
