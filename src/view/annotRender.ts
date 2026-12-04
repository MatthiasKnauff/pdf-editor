// Anmerkungen als SVG über der Seite darstellen (gleiche Geometrie wie beim Export)

import type { Annot, FontFamily, OcrWord, PageScale, Pt, Rect } from "../core/types";
import type { PageViewport } from "../core/viewport";
import { annotBounds, areaLabel, centroid, hasRect, lengthLabel, moveAnnot, symbolLines } from "../core/geometry";
import { MARKER_OPACITY } from "../core/annotations";
import { uprightFrame, quadsOf } from "../core/annotations";

const NS = "http://www.w3.org/2000/svg";

function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

export const FONT_CSS: Record<FontFamily, string> = {
  sans: "Arial, Helvetica, sans-serif",
  serif: "'Times New Roman', Times, serif",
  mono: "'Courier New', Courier, monospace",
};

const pts = (vp: PageViewport, list: Pt[]) => list.map((p) => vp.toView(p)).map((p) => `${p.x},${p.y}`).join(" ");

/** Gruppe im aufrechten Rahmen eines Rechtecks (Inhalt von y = -h bis 0) */
function frameGroup(vp: PageViewport, r: Rect, angle: number) {
  const f = uprightFrame(r, angle);
  const o = vp.toView({ x: f.x, y: f.y });
  const g = s("g", { transform: `translate(${o.x} ${o.y}) rotate(${vp.viewAngle(f.angle)})` });
  return { g, w: f.w * vp.scale, h: f.h * vp.scale };
}

function label(vp: PageViewport, at: Pt, text: string, color: string) {
  const v = vp.toView(at);
  const g = s("g", { class: "label" });
  const t = s("text", { x: v.x, y: v.y, "text-anchor": "middle", "dominant-baseline": "middle", fill: color, "font-size": 12, "font-weight": 600, "font-family": FONT_CSS.sans });
  t.textContent = text;
  const bg = s("rect", { fill: "#fff", "fill-opacity": 0.92, rx: 2 });
  g.append(bg, t);
  // Größe erst nach dem Einhängen messbar
  requestAnimationFrame(() => {
    try {
      const b = t.getBBox();
      bg.setAttribute("x", String(b.x - 3));
      bg.setAttribute("y", String(b.y - 1));
      bg.setAttribute("width", String(b.width + 6));
      bg.setAttribute("height", String(b.height + 2));
    } catch {
      /* nicht sichtbar */
    }
  });
  return g;
}

function arrowHead(vp: PageViewport, a: Pt, b: Pt, color: string, width: number) {
  const va = vp.toView(a);
  const vb = vp.toView(b);
  const ang = Math.atan2(vb.y - va.y, vb.x - va.x);
  const len = Math.max(8, width * 4) * vp.scale;
  const p1 = { x: vb.x - len * Math.cos(ang - 0.45), y: vb.y - len * Math.sin(ang - 0.45) };
  const p2 = { x: vb.x - len * Math.cos(ang + 0.45), y: vb.y - len * Math.sin(ang + 0.45) };
  return s("polygon", { points: `${vb.x},${vb.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`, fill: color });
}

/** Eine Anmerkung als SVG-Element */
export function annotElement(a: Annot, vp: PageViewport, scale?: PageScale): SVGElement | null {
  const k = vp.scale;
  switch (a.type) {
    case "ink":
      return s("polyline", { points: pts(vp, a.points), fill: "none", stroke: a.color, "stroke-width": a.width * k, "stroke-linecap": "round", "stroke-linejoin": "round", ...(a.marker ? { "stroke-opacity": MARKER_OPACITY } : {}) });
    case "cloud":
    case "check":
    case "cross": {
      const g = s("g");
      for (const l of symbolLines(a)) g.append(s("polyline", { points: pts(vp, l), fill: "none", stroke: a.color, "stroke-width": a.width * k, "stroke-linecap": "round", "stroke-linejoin": "round" }));
      return g;
    }
    case "line":
    case "arrow": {
      const g = s("g");
      const va = vp.toView(a.a);
      const vb = vp.toView(a.b);
      g.append(s("line", { x1: va.x, y1: va.y, x2: vb.x, y2: vb.y, stroke: a.color, "stroke-width": a.width * k, "stroke-linecap": "round" }));
      if (a.type === "arrow") g.append(arrowHead(vp, a.a, a.b, a.color, a.width));
      return g;
    }
    case "rect": {
      const r = vp.rectToView(a.rect);
      const sw = a.width * k;
      return s("rect", { x: r.x + sw / 2, y: r.y + sw / 2, width: Math.max(0, r.w - sw), height: Math.max(0, r.h - sw), fill: a.fill ?? "none", stroke: a.color, "stroke-width": sw });
    }
    case "ellipse": {
      const r = vp.rectToView(a.rect);
      return s("ellipse", { cx: r.x + r.w / 2, cy: r.y + r.h / 2, rx: r.w / 2, ry: r.h / 2, fill: a.fill ?? "none", stroke: a.color, "stroke-width": a.width * k });
    }
    case "highlight":
    case "underline":
    case "strike": {
      const g = s("g");
      for (const q of quadsOf(a)) {
        const r = vp.rectToView(q);
        if (a.type === "highlight") {
          g.append(s("rect", { x: r.x, y: r.y, width: r.w, height: r.h, fill: a.color, "fill-opacity": 0.4, style: "mix-blend-mode:multiply" }));
          continue;
        }
        // Linie entlang der Zeile (Zeilenrichtung: längere Seite)
        const horiz = r.w >= r.h;
        const t = Math.max(1, (horiz ? r.h : r.w) * 0.07);
        const f = a.type === "underline" ? 0.92 : 0.55;
        if (horiz) g.append(s("line", { x1: r.x, y1: r.y + r.h * f, x2: r.x + r.w, y2: r.y + r.h * f, stroke: a.color, "stroke-width": t }));
        else g.append(s("line", { x1: r.x + r.w * (1 - f), y1: r.y, x2: r.x + r.w * (1 - f), y2: r.y + r.h, stroke: a.color, "stroke-width": t }));
      }
      return g;
    }
    case "text": {
      const o = vp.toView(a.pos);
      const g = s("g");
      if (a.cover) {
        const c = vp.rectToView(a.cover);
        g.append(s("rect", { x: c.x, y: c.y, width: c.w, height: c.h, fill: "#fff" }));
      }
      const t = s("text", { transform: `translate(${o.x} ${o.y}) rotate(${vp.viewAngle(a.angle)})`, fill: a.color, "font-size": a.size * k, "font-family": FONT_CSS[a.font] });
      a.text.split("\n").forEach((line, i) => {
        const span = s("tspan", { x: 0, y: i * a.size * 1.2 * k });
        span.textContent = line || " ";
        t.append(span);
      });
      g.append(t);
      return g;
    }
    case "note": {
      const r = vp.rectToView({ x: a.pos.x, y: a.pos.y - 18, w: 18, h: 18 });
      const g = s("g", { class: "note" });
      g.append(
        s("rect", { x: r.x, y: r.y, width: r.w, height: r.h * 0.8, rx: 3, fill: a.color, stroke: "#8a6a10", "stroke-width": 1 }),
        s("polygon", { points: `${r.x + r.w * 0.25},${r.y + r.h * 0.8} ${r.x + r.w * 0.5},${r.y + r.h * 0.8} ${r.x + r.w * 0.25},${r.y + r.h}`, fill: a.color, stroke: "#8a6a10", "stroke-width": 1 }),
        s("line", { x1: r.x + r.w * 0.2, y1: r.y + r.h * 0.3, x2: r.x + r.w * 0.8, y2: r.y + r.h * 0.3, stroke: "#8a6a10" }),
        s("line", { x1: r.x + r.w * 0.2, y1: r.y + r.h * 0.5, x2: r.x + r.w * 0.65, y2: r.y + r.h * 0.5, stroke: "#8a6a10" }),
      );
      // Sprechblase mit dem Text: erscheint, wenn die Maus über dem Symbol steht (feste Bildschirmgröße)
      if (a.text.trim()) {
        const lines = wrapLines(a.text, 34);
        const lh = 15, padX = 8, w = Math.min(260, Math.max(...lines.map((l) => l.length)) * 6.6 + 2 * padX), h = lines.length * lh + 10;
        const pop = s("g", { class: "note-pop", transform: `translate(${r.x + r.w + 4} ${r.y})` });
        pop.append(s("rect", { x: 0, y: 0, width: w, height: h, rx: 5, fill: "#fff8d6", stroke: "#c9a227", "stroke-width": 1 }));
        const t = s("text", { x: padX, y: 5, "font-size": 12, "font-family": "Segoe UI, Arial, sans-serif", fill: "#222" });
        lines.forEach((l, i) => {
          const sp = s("tspan", { x: padX, y: 5 + (i + 1) * lh - 3 });
          sp.textContent = l || " ";
          t.append(sp);
        });
        pop.append(t);
        g.append(pop);
      }
      return g;
    }
    case "image": {
      const { g, w, h } = frameGroup(vp, a.rect, a.angle);
      g.append(s("image", { href: a.dataUrl, x: 0, y: -h, width: w, height: h, preserveAspectRatio: "none" }));
      return g;
    }
    case "stamp": {
      const { g, w, h } = frameGroup(vp, a.rect, a.angle);
      const bw = Math.max(1.5 * k, h * 0.06);
      const hasSub = a.sub.trim().length > 0;
      g.append(s("rect", { x: bw / 2, y: -h + bw / 2, width: w - bw, height: h - bw, fill: "none", stroke: a.color, "stroke-width": bw, "stroke-opacity": 0.9, rx: 2 }));
      const main = s("text", { x: w / 2, y: hasSub ? -h * 0.42 : -(h - h * 0.62 * 0.7) / 2, "text-anchor": "middle", fill: a.color, "fill-opacity": 0.9, "font-weight": 700, "font-family": FONT_CSS.sans, "font-size": h * (hasSub ? 0.48 : 0.62), lengthAdjust: "spacingAndGlyphs" });
      main.textContent = a.text;
      g.append(main);
      if (hasSub) {
        const sub = s("text", { x: w / 2, y: -h * 0.14, "text-anchor": "middle", fill: a.color, "font-family": FONT_CSS.sans, "font-size": h * 0.2 });
        sub.textContent = a.sub;
        g.append(sub);
      }
      // zu breiten Text in den Rahmen einpassen
      requestAnimationFrame(() => {
        try {
          const max = w - 4 * bw;
          if (main.getComputedTextLength() > max) main.setAttribute("textLength", String(max));
        } catch {
          /* unsichtbar */
        }
      });
      return g;
    }
    case "textedit": {
      // die Änderung zeichnet PDFium selbst; nur während der Eingabe das Original abdecken
      if (a.id !== "draft") return null;
      const r = vp.rectToView({ x: a.rect.x - 0.5, y: a.rect.y - 0.5, w: a.rect.w + 1, h: a.rect.h + 1 });
      return s("rect", { x: r.x, y: r.y, width: r.w, height: r.h, fill: "#fff" });
    }
    case "measure": {
      const g = s("g");
      const va = vp.toView(a.a);
      const vb = vp.toView(a.b);
      g.append(s("line", { x1: va.x, y1: va.y, x2: vb.x, y2: vb.y, stroke: a.color, "stroke-width": 1.5 }));
      const ang = Math.atan2(vb.y - va.y, vb.x - va.x);
      const t = { x: -Math.sin(ang) * 6, y: Math.cos(ang) * 6 };
      for (const p of [va, vb]) g.append(s("line", { x1: p.x - t.x, y1: p.y - t.y, x2: p.x + t.x, y2: p.y + t.y, stroke: a.color, "stroke-width": 1.5 }));
      g.append(label(vp, { x: (a.a.x + a.b.x) / 2, y: (a.a.y + a.b.y) / 2 }, lengthLabel(a.a, a.b, scale), a.color));
      return g;
    }
    case "area": {
      const g = s("g");
      g.append(s("polygon", { points: pts(vp, a.points), fill: a.color, "fill-opacity": 0.15, stroke: a.color, "stroke-width": 1.5, "stroke-linejoin": "round" }));
      if (a.points.length >= 3) g.append(label(vp, centroid(a.points), areaLabel(a.points, scale), a.color));
      return g;
    }
    case "ocr":
      return null;
  }
}

/** Auswahlrahmen mit Griff zum Vergrößern */
export function selectionElement(a: Annot, vp: PageViewport, griff = true): SVGElement | null {
  const b = annotBounds(a);
  if (!b) return null;
  const r = vp.rectToView(b);
  const g = s("g", { class: "selection" });
  g.append(s("rect", { x: r.x - 3, y: r.y - 3, width: r.w + 6, height: r.h + 6, fill: "none", stroke: "#2b6fd6", "stroke-width": 1, "stroke-dasharray": "4 3" }));
  if (griff && hasRect(a)) {
    g.append(s("rect", { class: "handle", x: r.x + r.w - 2, y: r.y + r.h - 2, width: 9, height: 9, fill: "#fff", stroke: "#2b6fd6", "stroke-width": 1.5 }));
  }
  return g;
}

/** Ebene einer Seite komplett neu zeichnen */
/** Ansicht „Erkannter Text“: jedes Wort farbig hinterlegt und lesbar darübergelegt */
function ocrLayer(words: OcrWord[], vp: PageViewport, stufe: (w: OcrWord) => "rot" | "orange" | null) {
  const g = s("g", { class: "ocr-text" });
  const farbe = { rot: "#ffc9c9", orange: "#ffe8cc" } as const;
  const rand = { rot: "#e03131", orange: "#f08c00" } as const;
  words.forEach((w, i) => {
    const r = vp.rectToView(w.rect);
    const st = stufe(w);
    const box = s("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 1.5, fill: st ? farbe[st] : "#d0ebff", "fill-opacity": 0.9, ...(st ? { stroke: rand[st], "stroke-width": st === "rot" ? 1.5 : 1 } : {}) });
    // Schrift so hoch wie das Wort, Breite auf die erkannte Box gestaucht (erkannt wird auf der gezeigten Seite: Wörter stehen dort aufrecht)
    const t = s("text", { x: r.x + r.w * 0.02, y: r.y + r.h / 2, "font-size": Math.max(4, r.h * 0.82), "font-family": FONT_CSS.sans, fill: st === "rot" ? "#a51111" : "#1b1b1b", "dominant-baseline": "central", textLength: Math.max(1, r.w * 0.96), lengthAdjust: "spacingAndGlyphs" });
    t.textContent = w.text;
    const e = s("g", { "data-ocr": i });
    e.append(box, t);
    g.append(e);
  });
  return g;
}

export function renderAnnotLayer(svg: SVGSVGElement, list: Annot[], vp: PageViewport, opts: { scale?: PageScale; selected?: string | null; draft?: Annot | null; hidden?: string | null; hits?: Rect[]; current?: Rect | null; ocr?: ((w: OcrWord) => "rot" | "orange" | null) | null; mehr?: string[]; weg?: Set<string> | null; rahmen?: Rect | null; versatz?: { ids: Set<string>; dx: number; dy: number } | null }) {
  const v = opts.versatz, zeig = (a: Annot) => (v?.ids.has(a.id) ? moveAnnot(a, v.dx, v.dy) : a);   // gemeinsames Verschieben: an der neuen Stelle zeigen
  svg.replaceChildren();
  svg.setAttribute("width", String(vp.width));
  svg.setAttribute("height", String(vp.height));
  if (opts.ocr) for (const a of list) if (a.type === "ocr") svg.append(ocrLayer(a.words, vp, opts.ocr));
  for (const h of opts.hits ?? []) {
    const r = vp.rectToView(h);
    const cur = opts.current && opts.current === h;
    svg.append(s("rect", { x: r.x - 1, y: r.y - 1, width: r.w + 2, height: r.h + 2, fill: cur ? "#ff9632" : "#ffd24d", "fill-opacity": cur ? 0.55 : 0.4, style: "mix-blend-mode:multiply" }));
  }
  for (const a of list) {
    if (a.id === opts.hidden || opts.weg?.has(a.id)) continue;
    const e = annotElement(zeig(a), vp, opts.scale);
    if (e) {
      e.dataset.id = a.id;
      svg.append(e);
    }
  }
  if (opts.draft) {
    const e = annotElement(opts.draft, vp, opts.scale);
    if (e) {
      e.classList.add("draft");
      svg.append(e);
    }
  }
  const sel = opts.selected && opts.selected !== opts.hidden ? list.find((a) => a.id === opts.selected) : null;
  if (sel) {
    const e = selectionElement(sel, vp);
    if (e) svg.append(e);
  }
  for (const id of opts.mehr ?? []) {   // mehrere gewählt: Rahmen ohne Griff
    const a = list.find((x) => x.id === id);
    const e = a && selectionElement(zeig(a), vp, false);
    if (e) svg.append(e);
  }
  if (opts.rahmen) {
    const r = vp.rectToView(opts.rahmen);
    svg.append(s("rect", { class: "auswahlrahmen", x: r.x, y: r.y, width: r.w, height: r.h, fill: "#2b6fd6", "fill-opacity": 0.08, stroke: "#2b6fd6", "stroke-width": 1, "stroke-dasharray": "4 3" }));
  }
}

/** Text in Zeilen von höchstens n Zeichen (an Leerzeichen), Zeilenumbrüche bleiben */
function wrapLines(text: string, n: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      if (line && (line + " " + word).length > n) {
        out.push(line);
        line = word;
      } else line = line ? line + " " + word : word;
    }
    out.push(line);
  }
  return out.slice(0, 20);
}
