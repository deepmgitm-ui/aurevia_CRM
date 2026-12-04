"use client";

import { useEffect, useId, useRef, useState } from "react";

type RimMap = { width: number; height: number; href: string };

// Based on the rounded-rim displacement approach in xenitV1/liquid-glass-skill
// (MIT). Generate a map of geometry only, never a screenshot or a DOM copy.
function makeRimMap(width: number, height: number, radius: number): RimMap | null {
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(width, 640);
  canvas.height = Math.min(height, 160);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const { width: w, height: h } = canvas;
  const pixels = ctx.createImageData(w, h);
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const corner = Math.min(radius, halfWidth, halfHeight);

  for (let row = 0; row < h; row++) {
    const y = ((row + 0.5) / h - 0.5) * height;
    for (let col = 0; col < w; col++) {
      const x = ((col + 0.5) / w - 0.5) * width;
      const qx = Math.abs(x) - halfWidth + corner;
      const qy = Math.abs(y) - halfHeight + corner;
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const out = Math.sqrt(ox * ox + oy * oy);
      const depth = corner - out - Math.min(Math.max(qx, qy), 0);
      const rim = depth < 0 ? 0 : Math.max(0, 1 - depth / 13);
      const strength = Math.round(118 * rim * rim);
      const nx = out ? ox / out : Number(qx > qy);
      const ny = out ? oy / out : Number(qx <= qy);
      const i = 4 * (row * w + col);
      pixels.data[i] = 128 - Math.round(Math.sign(x) * nx * strength);
      pixels.data[i + 1] = 128 - Math.round(Math.sign(y) * ny * strength);
      pixels.data[i + 2] = 128;
      pixels.data[i + 3] = 255;
    }
  }

  ctx.putImageData(pixels, 0, 0);
  return { width, height, href: canvas.toDataURL("image/png") };
}

export function GlassBackdrop({ surface = "toolbar" }: { surface?: "toolbar" | "popover" }) {
  // Vaso's design skill uses less displacement and more blur for a larger panel.
  // Keep the rim treatment; don't duplicate backdrop DOM when refraction is unavailable.
  const isPopover = surface === "popover";
  const backdrop = useRef<HTMLSpanElement>(null);
  const id = "crm-rim-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [map, setMap] = useState<RimMap | null>(null);

  useEffect(() => {
    const surface = backdrop.current;
    // CSS blur and the bevel are the default. SVG backdrop filters work in
    // Chromium, but can be ignored or lose blur on other engines.
    if (!surface || !/Chrome\/\d+/.test(navigator.userAgent) ||
        /Firefox|FxiOS|CriOS|EdgiOS/.test(navigator.userAgent) ||
        !CSS.supports("backdrop-filter", "url(#crm-rim)") ||
        typeof ResizeObserver === "undefined") return;
    const solid = window.matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)");
    let last = "";
    const sync = () => {
      if (solid.matches) {
        last = "";
        setMap(null);
        return;
      }
      const width = surface.clientWidth;
      const height = surface.clientHeight;
      const radius = parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0;
      const key = `${width}/${height}/${radius}`;
      if (width < 40 || height < 32 || key === last) return;
      last = key;
      setMap(makeRimMap(width, height, radius));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(surface);
    solid.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      solid.removeEventListener("change", sync);
    };
  }, []);

  return (
    <>
      {map && (
        <svg aria-hidden="true" className="pointer-events-none absolute size-0 overflow-hidden">
          <defs>
            <filter id={id} x="0" y="0" width={map.width} height={map.height} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
              <feImage href={map.href} x="0" y="0" width={map.width} height={map.height} preserveAspectRatio="none" result="rimImage" />
              <feDisplacementMap in="SourceGraphic" in2="rimImage" scale={isPopover ? 10 : 19} xChannelSelector="R" yChannelSelector="G" />
            </filter>
          </defs>
        </svg>
      )}
      <span
        ref={backdrop}
        aria-hidden="true"
        className="crm-glass-lens"
        style={map ? { backdropFilter: `url(#${id}) blur(${isPopover ? 12 : 7}px) saturate(155%)` } : undefined}
      />
    </>
  );
}
