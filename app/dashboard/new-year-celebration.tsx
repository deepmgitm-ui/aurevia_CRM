"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";

const fireworks = [
  { left: "16%", top: "16%", delay: "0ms", color: "#c58b27" },
  { left: "83%", top: "28%", delay: "320ms", color: "#078767" },
  { left: "72%", top: "72%", delay: "640ms", color: "#d6a63b" },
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
          const key = `aurevia-new-year-v2-${today.getFullYear()}`;
          firstVisit = !sessionStorage.getItem(key);
          if (firstVisit) sessionStorage.setItem(key, "seen");
        } catch {
          // Keep the seasonal greeting available when browser storage is disabled.
        }

        if (firstVisit && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          setShowFireworks(true);
          window.setTimeout(() => setShowFireworks(false), 2_800);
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
            <svg key={index} className="new-year-firework" viewBox="0 0 100 100" style={{ left, top, animationDelay: delay, color }}>
              <g stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                {Array.from({ length: 10 }, (_, ray) => (
                  <line key={ray} x1="50" y1="50" x2="50" y2={ray % 2 ? "21" : "12"} transform={`rotate(${ray * 36} 50 50)`} />
                ))}
              </g>
              <circle cx="50" cy="50" r="3.5" fill="currentColor" />
            </svg>
          ))}
        </div>
      )}
      {visible && (
        <aside className="new-year-greeting" aria-label="New Year greeting" role="status">
          <span className="new-year-mark" aria-hidden="true">✦</span>
          <span className="new-year-copy">
            <span className="new-year-year">{new Date().getFullYear()}</span>
            <span className="new-year-title">Happy New Year!</span>
          </span>
          <button type="button" onClick={() => setVisible(false)} aria-label="Dismiss New Year greeting">
            <X className="size-4" aria-hidden="true" />
          </button>
        </aside>
      )}
    </>
  );
}
