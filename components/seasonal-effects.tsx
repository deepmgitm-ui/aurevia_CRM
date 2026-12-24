"use client";

import { useEffect, useState } from "react";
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

  useEffect(() => {
    const update = () => setSeason(getSeason());
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <Image
      src={season === "christmas" ? "/christmas-logo.png" : "/logo.png"}
      alt={alt}
      width={width}
      height={height}
      sizes={sizes}
      preload={priority}
      className={`${className ?? ""}${season === "frost" ? " aurevia-frost-logo" : ""}`}
    />
  );
}

const flakes = Array.from({ length: 34 }, (_, index) => ({
  left: `${(index * 47 + 7) % 100}%`,
  delay: `${-((index * 13) % 23)}s`,
  duration: `${15 + ((index * 7) % 14)}s`,
  size: `${4 + ((index * 5) % 6)}px`,
  drift: `${((index * 19) % 100) - 50}px`,
}));

const hats = [
  { left: "14%", delay: "-12s", duration: "23s", size: "25px" },
  { left: "42%", delay: "-4s", duration: "28s", size: "21px" },
  { left: "73%", delay: "-19s", duration: "25s", size: "24px" },
  { left: "91%", delay: "-8s", duration: "30s", size: "20px" },
];

export function SeasonalEffects() {
  const [season, setSeason] = useState<Season>("off");

  useEffect(() => {
    const update = () => setSeason(getSeason());
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (season !== "christmas") return null;

  return (
    <div className="seasonal-sky" aria-hidden="true">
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
            ["--snow-drift" as string]: flake.drift,
          } as CSSProperties}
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
        />
      ))}
    </div>
  );
}
