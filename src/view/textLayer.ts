// Unsichtbare Textebene über der Seite: Markieren/Kopieren von Text und „Text ändern“

import type { TextRun } from "../core/engine";
import type { PageViewport } from "../core/viewport";

let measureCtx: CanvasRenderingContext2D | null = null;

function measure(text: string, px: number, family: string): number {
  measureCtx ??= document.createElement("canvas").getContext("2d")!;
  measureCtx.font = `${px}px ${family}`;
  return measureCtx.measureText(text).width;
}

export function runFamily(r: TextRun): string {
  return r.mono ? "monospace" : r.serif ? "serif" : "sans-serif";
}

/** Länge eines Stücks entlang der Laufrichtung (PDF-Punkte) */
export function runLength(r: TextRun): number {
  if (!r.xs.length) return 0;
  return r.xs[r.xs.length - 1][1] - r.xs[0][0];
}

export function buildTextLayer(el: HTMLDivElement, runs: TextRun[], vp: PageViewport) {
  const frag = document.createDocumentFragment();
  runs.forEach((r, i) => {
    const span = document.createElement("span");
    span.textContent = r.text;
    span.dataset.run = String(i);
    const px = Math.max(1, r.size * vp.scale);
    const family = runFamily(r);
    const o = vp.toView({ x: r.origin[0], y: r.origin[1] });
    const ang = vp.viewAngle(r.angle);
    const target = runLength(r) * vp.scale;
    const natural = measure(r.text, px, family);
    const sx = natural > 0 && target > 0 ? target / natural : 1;
    span.style.fontSize = `${px}px`;
    span.style.fontFamily = family;
    // Grundlinie liegt bei ca. 0,8 em unter der Oberkante
    span.style.transform = `translate(${o.x}px, ${o.y}px) rotate(${ang}deg) translate(0, ${-0.8 * px}px) scaleX(${sx})`;
    frag.append(span);
  });
  el.replaceChildren(frag);
}
