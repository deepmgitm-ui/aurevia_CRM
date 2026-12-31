"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";

const fireworks = [
  { left: "15%", top: "20%", delay: "0ms", color: "#e4b84f" },
  { left: "82%", top: "18%", delay: "340ms", color: "#38b99a" },
  { left: "49%", top: "40%", delay: "680ms", color: "#f2d17a" },
  { left: "24%", top: "68%", delay: "1020ms", color: "#36aa8d" },
  { left: "78%", top: "73%", delay: "1360ms", color: "#e7bc59" },
] as const;

export function NewYearCelebration() {
  const [active, setActive] = useState(false);
  const [visible, setVisible] = useState(true);
  const [showFireworks, setShowFireworks] = useState(false);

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
          const key = `aurevia-new-year-v3-${today.getFullYear()}`;
          firstVisit = !sessionStorage.getItem(key);
          if (firstVisit) sessionStorage.setItem(key, "seen");
        } catch {
          // Keep the seasonal greeting available when browser storage is disabled.
        }

        if (firstVisit && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          setShowFireworks(true);
          window.setTimeout(() => setShowFireworks(false), 4_400);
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
      {showFireworks && (
        <div className="new-year-fireworks" aria-hidden="true">
          {fireworks.map(({ left, top, delay, color }, index) => (
            <svg key={index} className="new-year-firework" viewBox="0 0 120 120" style={{ left, top, animationDelay: delay, color }}>
              <circle className="new-year-firework-ring" cx="60" cy="60" r="29" fill="none" stroke="currentColor" strokeWidth="0.7" />
              <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                {Array.from({ length: 16 }, (_, ray) => (
                  <line key={ray} x1="60" y1="60" x2="60" y2={ray % 2 ? "27" : "10"} transform={`rotate(${ray * 22.5} 60 60)`} />
                ))}
              </g>
              <circle cx="60" cy="60" r="4" fill="#fff8df" />
              <circle cx="60" cy="60" r="2.2" fill="currentColor" />
            </svg>
          ))}
        </div>
      )}
      {visible && (
        <aside className="new-year-greeting" aria-label="New Year greeting" role="status">
          <span className="new-year-mark" aria-hidden="true">✦</span>
          <span className="new-year-title">Happy New Year!</span>
          <span className="new-year-year">{new Date().getFullYear()}</span>
          <button type="button" onClick={() => setVisible(false)} aria-label="Dismiss New Year greeting">
            <X className="size-4" aria-hidden="true" />
          </button>
        </aside>
      )}
    </>
  );
}
