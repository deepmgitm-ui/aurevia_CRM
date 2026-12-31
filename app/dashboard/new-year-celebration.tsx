"use client";

import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";

const fireworks = [
  { left: "15%", top: "20%", delay: "0ms", color: "#e4b84f" },
  { left: "82%", top: "18%", delay: "340ms", color: "#38b99a" },
  { left: "49%", top: "40%", delay: "680ms", color: "#f2d17a" },
  { left: "24%", top: "68%", delay: "1020ms", color: "#36aa8d" },
  { left: "78%", top: "73%", delay: "1360ms", color: "#e7bc59" },
  { left: "91%", top: "51%", delay: "1700ms", color: "#46bf9b" },
] as const;

export function NewYearCelebration() {
  const [active, setActive] = useState(false);
  const [fireworksPaused, setFireworksPaused] = useState(false);
  const [fireworkCycle, setFireworkCycle] = useState(0);
  const [introVisible, setIntroVisible] = useState(false);

  useEffect(() => {
    let dateTimer: number;
    let introTimer: number | undefined;
    let started = false;

    const update = () => {
      const today = new Date();
      const inWindow = today.getMonth() === 0 && today.getDate() <= 7;
      setActive(inWindow);
      if (!inWindow && !(today.getMonth() === 11 && today.getDate() === 31)) return;

      if (inWindow && !started) {
        started = true;
        setFireworkCycle((cycle) => cycle + 1);
        if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          setIntroVisible(true);
          introTimer = window.setTimeout(() => setIntroVisible(false), 2_800);
        }
      }

      dateTimer = window.setTimeout(
        update,
        new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime() - today.getTime(),
      );
    };

    dateTimer = window.setTimeout(update, 0);
    return () => {
      window.clearTimeout(dateTimer);
      if (introTimer !== undefined) window.clearTimeout(introTimer);
    };
  }, []);

  useEffect(() => {
    if (!active || fireworksPaused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setFireworkCycle((cycle) => cycle + 1), 5_000);
    return () => window.clearInterval(timer);
  }, [active, fireworksPaused]);

  if (!active) return null;

  return (
    <>
      {!fireworksPaused && (
        <div className="new-year-fireworks" aria-hidden="true">
          {fireworks.map(({ left, top, delay, color }, index) => (
            <svg
              key={`${index}-${fireworkCycle}`}
              className="new-year-firework"
              viewBox="0 0 120 120"
              style={{ left, top, animationDelay: delay, color }}
            >
              <circle cx="60" cy="60" r="29" fill="none" stroke="currentColor" strokeWidth="0.7" />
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
      {introVisible && (
        <div className="new-year-intro" role="status" aria-label={`Happy New Year ${new Date().getFullYear()}`}>
          <div className="new-year-intro-card">
            <span className="new-year-intro-year">{new Date().getFullYear()}</span>
            <h1>Happy New Year!</h1>
            <span className="new-year-intro-rule" aria-hidden="true" />
          </div>
        </div>
      )}
      <button
        className="new-year-motion-control"
        type="button"
        onClick={() => {
          if (fireworksPaused) setFireworkCycle((cycle) => cycle + 1);
          setFireworksPaused((paused) => !paused);
        }}
        aria-label={fireworksPaused ? "Play New Year fireworks" : "Pause New Year fireworks"}
      >
        {fireworksPaused ? <Play className="size-4" aria-hidden="true" /> : <Pause className="size-4" aria-hidden="true" />}
      </button>
    </>
  );
}
