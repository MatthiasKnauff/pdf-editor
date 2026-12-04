// Texterkennung: reine Hilfen ohne Oberfläche (Seitenangabe lesen, Wörter zu Zeilen)

import type { OcrWord } from "../core/types";

/** „1-3, 5“ → Seitennummern (1-basiert), ungültig → null */
export function seitenLesen(s: string, n: number): number[] | null {
  const out = new Set<number>();
  for (const teil of s.split(/[,;]/).map((t) => t.trim()).filter(Boolean)) {
    const m = /^(\d+)\s*(?:[-–]\s*(\d+))?$/.exec(teil);
    if (!m) return null;
    const a = +m[1], b = m[2] ? +m[2] : a;
    if (a < 1 || b > n || a > b) return null;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}

/** Wörter zu Zeilen (von oben nach unten, links nach rechts) */
export function zeilen(words: OcrWord[]): string[] {
  const rest = [...words].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const out: string[] = [];
  while (rest.length) {
    const first = rest.shift()!;
    const line = [first];
    const mitte = first.rect.y + first.rect.h / 2;
    for (let k = 0; k < rest.length; ) {
      const r = rest[k].rect;
      if (Math.abs(r.y + r.h / 2 - mitte) < Math.max(r.h, first.rect.h) * 0.5) line.push(...rest.splice(k, 1));
      else k++;
    }
    out.push(line.sort((a, b) => a.rect.x - b.rect.x).map((w) => w.text).join(" "));
  }
  return out;
}

