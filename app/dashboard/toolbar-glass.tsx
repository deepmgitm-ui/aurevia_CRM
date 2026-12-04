"use client";

import { useEffect, useId, useRef, useState } from "react";

type RimMap = { width: number; height: number; href: string };

// An independent rounded-rectangle lens inspired by Efaz's wide Reach and
// softened interior. This map contains only geometry, never backdrop pixels.
function makeLensMap(width: number, height: number, radius: number, reachRatio: number): RimMap | null {
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(width, 512);
  canvas.height = Math.min(height, 128);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const { width: w, height: h } = canvas;
  const stepX = width / w;
  const stepY = height / h;
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const corner = Math.min(radius, halfWidth, halfHeight);
  const reach = Math.min(width, height) * reachRatio;
  const soften = Math.min(9, reach * 0.2);
  const dome = new Float32Array(w * h);

  function inside(x: number, y: number) {
    const xEdge = Math.abs(x) - halfWidth + corner;
    const yEdge = Math.abs(y) - halfHeight + corner;
    return corner - Math.hypot(Math.max(xEdge, 0), Math.max(yEdge, 0)) -
      Math.min(Math.max(xEdge, yEdge), 0);
  }

  for (let row = 0; row < h; row++) {
    const y = (row + 0.5) * stepY - halfHeight;
    for (let col = 0; col < w; col++) {
      const x = (col + 0.5) * stepX - halfWidth;
      const d = inside(x, y);
      if (d <= 0) continue;
      // Blend nearby distances only on the interior so the outline stays sharp.
      const t = Math.min(1, d / (reach * 0.35));
      const rounded = (4 * d + inside(x - soften, y) + inside(x + soften, y) +
        inside(x, y - soften) + inside(x, y + soften)) / 8;
      const f = t * t * (3 - 2 * t);
      const p = Math.min(1, (d + (rounded - d) * f) / reach);
      dome[row * w + col] = Math.sqrt(p * (2 - p));
    }
  }

  const pixels = ctx.createImageData(w, h);
  for (let row = 0; row < h; row++) {
    const top = Math.max(0, row - 1);
    const bottom = Math.min(h - 1, row + 1);
    for (let col = 0; col < w; col++) {
      const left = Math.max(0, col - 1);
      const right = Math.min(w - 1, col + 1);
      const dx = (dome[row * w + right] - dome[row * w + left]) / ((right - left) * stepX);
      const dy = (dome[bottom * w + col] - dome[top * w + col]) / ((bottom - top) * stepY);
      // The surface's slope is the direction of the displacement. Normalize
      // it to bound the maximum offset even where the surface is steepest.
      const gx = dx * reach * 0.9;
      const gy = dy * reach * 0.9;
      const normal = 120 / Math.hypot(1, gx, gy);
      const i = 4 * (row * w + col);
      pixels.data[i] = Math.round(127.5 + gx * normal);
      pixels.data[i + 1] = Math.round(127.5 + gy * normal);
      pixels.data[i + 2] = 128;
      pixels.data[i + 3] = 255;
    }
  }

  ctx.putImageData(pixels, 0, 0);
  return { width, height, href: canvas.toDataURL("image/png") };
}

export function GlassBackdrop({ surface = "toolbar" }: { surface?: "toolbar" | "popover" }) {
  // Keep more tint on the popover than the toolbar so notification text stays legible.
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
      setMap(makeLensMap(width, height, radius, isPopover ? 0.52 : 0.68));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(surface);
    solid.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      solid.removeEventListener("change", sync);
    };
  }, [isPopover]);

  return (
    <>
      {map && (
        <svg aria-hidden="true" className="pointer-events-none absolute size-0 overflow-hidden">
          <defs>
            <filter id={id} x="0" y="0" width={map.width} height={map.height} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
              <feImage href={map.href} x="0" y="0" width={map.width} height={map.height} preserveAspectRatio="none" result="rimImage" />
              <feDisplacementMap in="SourceGraphic" in2="rimImage" scale={isPopover ? 29 : 40} xChannelSelector="R" yChannelSelector="G" />
            </filter>
          </defs>
        </svg>
      )}
      <span
        ref={backdrop}
        aria-hidden="true"
        className="crm-glass-lens"
        data-refraction={map ? "ready" : undefined}
        style={map ? { backdropFilter: `url(#${id}) blur(${isPopover ? 2.8 : 1.5}px) saturate(138%)` } : undefined}
      />
    </>
  );
}
