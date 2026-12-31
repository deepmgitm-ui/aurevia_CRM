"use client";

import { useEffect, useState } from "react";
import { Pause, Play, X } from "lucide-react";

const pieces = [
  ["4%", "#10b981", "0s"], ["12%", "#fbbf24", "1.4s"], ["21%", "#34d399", "3.1s"],
  ["31%", "#f59e0b", "0.8s"], ["43%", "#6ee7b7", "2.4s"], ["55%", "#fbbf24", "4s"],
  ["66%", "#10b981", "1.9s"], ["76%", "#34d399", "3.6s"], ["87%", "#f59e0b", "0.3s"], ["96%", "#6ee7b7", "2.8s"],
] as const;

export function NewYearCelebration() {
  const [active, setActive] = useState(false);
  const [visible, setVisible] = useState(true);
  const [rainPaused, setRainPaused] = useState(false);

  useEffect(() => {
    let timer: number;
    let celebrated = false;

    const update = () => {
      const today = new Date();
      const inWindow = today.getMonth() === 0 && today.getDate() <= 7;
      setActive(inWindow);
      if (!inWindow && !(today.getMonth() === 11 && today.getDate() === 31)) return;

      if (inWindow && !celebrated) {
        celebrated = true;
        let firstVisit = true;
        try {
          const key = `aurevia-new-year-${today.getFullYear()}`;
          firstVisit = !sessionStorage.getItem(key);
          if (firstVisit) sessionStorage.setItem(key, "seen");
        } catch {
          // Keep the seasonal greeting available when browser storage is disabled.
        }

        if (firstVisit && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          void import("canvas-confetti").then((module) => {
            const confetti = typeof module === "function" ? module : module.default;
            confetti({
              particleCount: 110,
              spread: 85,
              startVelocity: 38,
              origin: { y: 0.58 },
              colors: ["#047857", "#10b981", "#f59e0b", "#fbbf24", "#ffffff"],
              disableForReducedMotion: true,
              zIndex: 60,
            });
          }).catch(() => undefined);
        }
      }

      timer = window.setTimeout(update, new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime() - today.getTime());
    };

    timer = window.setTimeout(update, 0);
    return () => window.clearTimeout(timer);
  }, []);

  if (!active) return null;

  return (
    <>
      <div className={`new-year-rain${rainPaused ? " is-paused" : ""}`} aria-hidden="true">
        {pieces.map(([left, color, delay], index) => (
          <span key={index} style={{ left, backgroundColor: color, animationDelay: delay }} />
        ))}
      </div>
      {visible && (
        <aside className="new-year-greeting" aria-label="New Year greeting">
          <span aria-hidden="true">✦</span>
          <span>Happy New Year!</span>
          <span aria-hidden="true">✦</span>
          <button
            type="button"
            onClick={() => setRainPaused((paused) => !paused)}
            aria-label={rainPaused ? "Resume falling confetti" : "Pause falling confetti"}
          >
            {rainPaused ? <Play className="size-4" aria-hidden="true" /> : <Pause className="size-4" aria-hidden="true" />}
          </button>
          <button type="button" onClick={() => setVisible(false)} aria-label="Dismiss New Year greeting">
            <X className="size-4" aria-hidden="true" />
          </button>
        </aside>
      )}
    </>
  );
}
