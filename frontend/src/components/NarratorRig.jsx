import { useEffect, useState } from "react";

const MOUTH_PATHS = [
  "M -10 10 Q 0 11 10 10", // 0: rest / closed
  "M -9 9 Q 0 15 9 9 Q 0 11 -9 9", // 1: slight open
  "M -10 8 Q 0 20 10 8 Q 0 13 -10 8", // 2: mid vowel
  "M -11 7 C -6 22 6 22 11 7 C 5 11 -5 11 -11 7", // 3: wide open
];

export default function NarratorRig({
  speaking = false,
  amplitude = 0,
  interrupted = false,
  thinking = false,
  questionText = "",
  statusText = "",
  connections = [],
  showConnections = false,
  citations = [],
  onSelectCitation,
  onNarratorClick,
  cursorOffset = { x: 0, y: 0 },
}) {
  const [blink, setBlink] = useState(false);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    let timer;
    function scheduleBlink() {
      const delay = 2400 + Math.random() * 3200;
      timer = setTimeout(() => {
        setBlink(true);
        setTimeout(() => {
          setBlink(false);
          scheduleBlink();
        }, 130);
      }, delay);
    }
    scheduleBlink();
    return () => clearTimeout(timer);
  }, []);

  const mouthLevel = !speaking
    ? 0
    : amplitude > 0.58
      ? 3
      : amplitude > 0.32
        ? 2
        : amplitude > 0.1
          ? 1
          : 0;

  const gazeX = Math.max(-3.5, Math.min(3.5, cursorOffset.x * 4));
  const gazeY = Math.max(-2.5, Math.min(2.5, cursorOffset.y * 3));
  const browLift = thinking ? -4 : interrupted ? -2.5 : speaking ? -1 : 0;
  const handRotate = interrupted || thinking ? -28 : speaking ? -10 - amplitude * 14 : 0;

  return (
    <svg
      viewBox="0 0 1280 720"
      className="stage-hud-svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="savant-iridescent" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#60a5fa" />
          <stop offset="45%" stopColor="#a78bfa" />
          <stop offset="100%" stopColor="#34d399" />
        </linearGradient>
        <linearGradient id="connection-flow" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#60a5fa" stopOpacity="0.1" />
          <stop offset="50%" stopColor="#a78bfa" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#34d399" stopOpacity="0.2" />
        </linearGradient>
        <filter id="hud-glow" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="6" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {showConnections && connections.length > 0 && (
        <g id="cross-chapter-overlay" className="hud-connections">
          {connections.slice(0, 5).map((conn, idx) => {
            const x1 = 150 + idx * 170;
            const x2 = Math.min(1120, x1 + 260);
            const yTop = 58 + (idx % 2) * 32;
            const midX = (x1 + x2) / 2;
            const ctrlY = yTop - 36;
            return (
              <g key={`${conn.from_label}-${conn.to_label}-${idx}`}>
                <path
                  d={`M ${x1} ${yTop} Q ${midX} ${ctrlY} ${x2} ${yTop}`}
                  fill="none"
                  stroke="url(#connection-flow)"
                  strokeWidth="2"
                  strokeDasharray="8 6"
                  className="hud-flow-path"
                />
                <circle cx={x1} cy={yTop} r="4.5" fill="#60a5fa" filter="url(#hud-glow)" />
                <circle cx={x2} cy={yTop} r="4.5" fill="#34d399" filter="url(#hud-glow)" />
                <rect x={x1 - 54} y={yTop + 8} width="108" height="22" rx="11" fill="rgba(10,15,28,0.86)" stroke="rgba(96,165,250,0.4)" />
                <text x={x1} y={yTop + 23} textAnchor="middle" fill="#cbd5e1" fontSize="10.5" fontFamily="Inter, sans-serif">
                  {conn.from_label.slice(0, 15)}
                </text>
                <rect x={x2 - 54} y={yTop + 8} width="108" height="22" rx="11" fill="rgba(10,15,28,0.86)" stroke="rgba(52,211,153,0.4)" />
                <text x={x2} y={yTop + 23} textAnchor="middle" fill="#cbd5e1" fontSize="10.5" fontFamily="Inter, sans-serif">
                  {conn.to_label.slice(0, 15)}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {citations.length > 0 && (
        <g id="stage-citation-pills" className="hud-interactive">
          {citations.slice(0, 3).map((cit, idx) => {
            const y = 626 + idx * 26;
            return (
              <g
                key={`${cit.label}-${idx}`}
                transform={`translate(24, ${y - (citations.slice(0, 3).length - 1) * 18})`}
                className="hud-citation-pill"
                onClick={() => onSelectCitation?.(cit, idx)}
              >
                <rect width="260" height="22" rx="11" fill="rgba(9,13,24,0.82)" stroke="rgba(167,139,250,0.42)" />
                <circle cx="13" cy="11" r="3.5" fill="#a78bfa" />
                <text x="24" y="15" fill="#e2e8f0" fontSize="11" fontFamily="JetBrains Mono, monospace">
                  {(cit.location ? `${cit.location} · ` : "") + cit.label.slice(0, 24)}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {(interrupted || thinking) && (
        <g id="interruption-bubble" transform="translate(740, 488)">
          <rect
            x="0"
            y="0"
            width="330"
            height="96"
            rx="18"
            fill="rgba(11, 16, 30, 0.92)"
            stroke="url(#savant-iridescent)"
            strokeWidth="1.5"
            filter="url(#hud-glow)"
          />
          <text x="18" y="26" fill="#93c5fd" fontSize="11" fontWeight="700" fontFamily="Inter, sans-serif" letterSpacing="1.2">
            {thinking ? "SAVANT REASONING..." : "INTERRUPTION DOCK ACTIVE"}
          </text>
          <text x="18" y="52" fill="#f8fafc" fontSize="14" fontFamily="Inter, sans-serif">
            {(questionText || statusText || "Ask anything about this frame...").slice(0, 40)}
          </text>
          <text x="18" y="74" fill="#94a3b8" fontSize="12" fontFamily="Inter, sans-serif">
            {(questionText || statusText || "Timeline paused — press Enter to ask").slice(40, 82)}
          </text>
        </g>
      )}

      <g
        id="narrator-rig"
        className="narrator-rig-interactive"
        transform={`translate(1168, 612) scale(${hovered ? 1.07 : 1})`}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={() => onNarratorClick?.()}
      >
        <circle
          cx="0"
          cy="0"
          r={speaking ? 54 + amplitude * 14 : interrupted || thinking ? 58 : 48}
          fill="none"
          stroke="url(#savant-iridescent)"
          strokeWidth={speaking || interrupted || thinking ? "2.4" : "1.2"}
          opacity={speaking || interrupted || thinking ? 0.85 : 0.35}
          className={speaking || interrupted || thinking ? "narrator-wave-ring" : ""}
        />
        {(speaking || interrupted || thinking) && (
          <circle
            cx="0"
            cy="0"
            r={62 + amplitude * 18}
            fill="none"
            stroke="#a78bfa"
            strokeWidth="1"
            strokeDasharray="4 6"
            opacity="0.45"
            className="narrator-orbit-ring"
          />
        )}

        <g id="narrator-body">
          <circle cx="0" cy="0" r="42" fill="#0d1324" stroke="url(#savant-iridescent)" strokeWidth="2" />
          <path d="M -26 32 C -22 18 22 18 26 32" fill="#18233f" stroke="rgba(148,163,184,0.3)" strokeWidth="1.2" />
        </g>

        <g id="narrator-brows" transform={`translate(0, ${browLift})`}>
          <path d="M -17 -13 Q -11 -16 -5 -13" fill="none" stroke="#93c5fd" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M 5 -13 Q 11 -16 17 -13" fill="none" stroke="#93c5fd" strokeWidth="2.2" strokeLinecap="round" />
        </g>

        <g id="narrator-eyes" transform={`translate(${gazeX}, ${gazeY})`}>
          {blink ? (
            <>
              <line x1="-15" y1="-5" x2="-7" y2="-5" stroke="#e2e8f0" strokeWidth="2.2" strokeLinecap="round" />
              <line x1="7" y1="-5" x2="15" y2="-5" stroke="#e2e8f0" strokeWidth="2.2" strokeLinecap="round" />
            </>
          ) : (
            <>
              <circle cx="-11" cy="-5" r="4" fill="#e2e8f0" />
              <circle cx="11" cy="-5" r="4" fill="#e2e8f0" />
              <circle cx="-10.5" cy="-5" r="1.8" fill="#0f172a" />
              <circle cx="11.5" cy="-5" r="1.8" fill="#0f172a" />
            </>
          )}
        </g>

        <g id="narrator-mouth">
          <path
            d={MOUTH_PATHS[mouthLevel]}
            fill={mouthLevel >= 2 ? "#38bdf8" : "none"}
            fillOpacity={mouthLevel >= 2 ? 0.35 : 0}
            stroke="#e2e8f0"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>

        <g id="narrator-hand" transform={`translate(-34, 18) rotate(${handRotate})`}>
          <path
            d="M 0 0 L -14 -14 L -18 -10 M -14 -14 L -10 -19"
            fill="none"
            stroke="#a78bfa"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="-15" cy="-15" r="3" fill="#34d399" />
        </g>
      </g>
    </svg>
  );
}
