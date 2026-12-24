"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import type { CSSProperties } from "react";

type Season = "christmas" | "frost" | "off";

function getSeason(now = new Date()): Season {
  const month = now.getMonth();
  const day = now.getDate();
  if (month === 11 && day <= 25) return "christmas";
  if (month === 11 && day <= 31) return "frost";
  return "off";
}

export function SeasonalLogo({
  className,
  alt = "Aurevia Healthcare",
  width,
  height,
  priority = false,
  sizes,
}: {
  className?: string;
  alt?: string;
  width: number;
  height: number;
  priority?: boolean;
  sizes?: string;
}) {
  const [season, setSeason] = useState<Season>("off");
  const isChristmas = season === "christmas";

  useEffect(() => {
    const update = () => setSeason(getSeason());
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <Image
      src={isChristmas ? "/christmas-logo-framed.svg" : "/logo.png"}
      alt={alt}
      width={isChristmas ? 1074 : width}
      height={isChristmas ? 584 : height}
      sizes={sizes}
      preload={priority}
      className={`${className ?? ""}${season === "christmas" ? " aurevia-christmas-logo" : ""}${season === "frost" ? " aurevia-frost-logo" : ""}`}
    />
  );
}

const flakes = Array.from({ length: 72 }, (_, index) => ({
  left: `${(index * 47 + 7) % 100}%`,
  delay: `${-((index * 13) % 23)}s`,
  duration: `${15 + ((index * 7) % 14)}s`,
  size: `${4 + ((index * 5) % 6)}px`,
  drift: `${((index * 19) % 100) - 50}px`,
  depth: 0.25 + ((index * 11) % 75) / 100,
}));

const hats = [
  { left: "8%", delay: "-12s", duration: "23s", size: "28px", depth: 0.85 },
  { left: "27%", delay: "-4s", duration: "28s", size: "22px", depth: 0.45 },
  { left: "49%", delay: "-19s", duration: "25s", size: "30px", depth: 0.95 },
  { left: "68%", delay: "-8s", duration: "30s", size: "21px", depth: 0.4 },
  { left: "86%", delay: "-15s", duration: "26s", size: "27px", depth: 0.75 },
];

export function SeasonalEffects() {
  const [season, setSeason] = useState<Season>("off");
  const skyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const update = () => setSeason(getSeason());
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (season !== "christmas") return;
    const sky = skyRef.current;
    if (!sky || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let frame = 0;
    const moveWithPointer = (event: PointerEvent) => {
      if (frame) return;
      const pointerX = event.clientX;
      const pointerY = event.clientY;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const x = (pointerX / window.innerWidth - 0.5) * 2;
        const y = (pointerY / window.innerHeight - 0.5) * 2;
        sky.querySelectorAll<HTMLElement>("[data-depth]").forEach((particle) => {
          const depth = Number(particle.dataset.depth) || 0;
          particle.style.translate = `${x * depth * -15}px ${y * depth * -10}px`;
        });
        sky.style.setProperty("--pointer-x", `${pointerX}px`);
        sky.style.setProperty("--pointer-y", `${pointerY}px`);
      });
    };

    window.addEventListener("pointermove", moveWithPointer, { passive: true });
    return () => {
      window.removeEventListener("pointermove", moveWithPointer);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [season]);

  if (season !== "christmas") return null;

  return (
    <div className="seasonal-sky" aria-hidden="true" ref={skyRef}>
      {flakes.map((flake, index) => (
        <span
          key={`flake-${index}`}
          className="seasonal-snowflake"
          style={{
            left: flake.left,
            animationDelay: flake.delay,
            animationDuration: flake.duration,
            width: flake.size,
            height: flake.size,
            opacity: 0.45 + flake.depth * 0.55,
            filter: `blur(${(1 - flake.depth) * 1.4}px)`,
            ["--depth" as string]: flake.depth,
            ["--snow-drift" as string]: flake.drift,
          } as CSSProperties}
          data-depth={flake.depth}
        />
      ))}
      {hats.map((hat, index) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={`hat-${index}`}
          className="seasonal-hat"
          src="/santa-hat.svg"
          alt=""
          style={{
            left: hat.left,
            animationDelay: hat.delay,
            animationDuration: hat.duration,
            width: hat.size,
          }}
          data-depth={hat.depth}
        />
      ))}
    </div>
  );
}
