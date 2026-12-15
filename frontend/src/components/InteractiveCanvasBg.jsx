import { useEffect, useRef } from "react";

export default function InteractiveCanvasBg({ pointerRef }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent || "")) return undefined;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return undefined;

    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;

    let width = (canvas.width = window.innerWidth || 1280);
    let height = (canvas.height = window.innerHeight || 720);
    let rafId = 0;

    const count = Math.min(54, Math.max(26, Math.floor((width * height) / 28000)));
    const nodes = Array.from({ length: count }, (_, i) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.36,
      vy: (Math.random() - 0.5) * 0.36,
      r: 1.4 + (i % 3) * 0.7,
      hue: i % 3 === 0 ? "96, 165, 250" : i % 3 === 1 ? "167, 139, 250" : "52, 211, 153",
    }));

    function onResize() {
      width = canvas.width = window.innerWidth || 1280;
      height = canvas.height = window.innerHeight || 720;
    }
    window.addEventListener("resize", onResize);

    function frame() {
      ctx.clearRect(0, 0, width, height);
      const px = (pointerRef?.current?.x ?? 0.5) * width;
      const py = (pointerRef?.current?.y ?? 0.35) * height;

      // Soft cursor light bloom on canvas so lighting stays visible across the black studio.
      const glow = ctx.createRadialGradient(px, py, 0, px, py, 280);
      glow.addColorStop(0, "rgba(59, 130, 246, 0.16)");
      glow.addColorStop(0.45, "rgba(99, 102, 241, 0.07)");
      glow.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const dx = px - n.x;
        const dy = py - n.y;
        const dist = Math.hypot(dx, dy);

        // Subtle magnetic pull toward cursor within 220px, gentle drift otherwise.
        if (dist < 220 && dist > 8) {
          const pull = (1 - dist / 220) * 0.045;
          n.vx += (dx / dist) * pull;
          n.vy += (dy / dist) * pull;
        }

        n.vx *= 0.985;
        n.vy *= 0.985;
        n.x += n.vx;
        n.y += n.vy;

        if (n.x < 0) n.x = width;
        if (n.x > width) n.x = 0;
        if (n.y < 0) n.y = height;
        if (n.y > height) n.y = 0;

        // Cursor-proximity glow
        const near = Math.max(0, 1 - dist / 240);
        if (near > 0.05) {
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(px, py);
          ctx.strokeStyle = `rgba(${n.hue}, ${(near * 0.24).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        for (let j = i + 1; j < nodes.length; j += 1) {
          const m = nodes[j];
          const nd = Math.hypot(n.x - m.x, n.y - m.y);
          if (nd < 130) {
            const alpha = (1 - nd / 130) * (0.09 + near * 0.14);
            ctx.beginPath();
            ctx.moveTo(n.x, n.y);
            ctx.lineTo(m.x, m.y);
            ctx.strokeStyle = `rgba(148, 163, 184, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r + near * 1.6, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${n.hue}, ${(0.28 + near * 0.65).toFixed(3)})`;
        ctx.fill();
      }

      rafId = requestAnimationFrame(frame);
    }

    rafId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
    };
  }, [pointerRef]);

  return <canvas ref={canvasRef} className="reactive-constellation" aria-hidden="true" />;
}
