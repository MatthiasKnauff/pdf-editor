// Texterkennung: reine Hilfen ohne Oberfläche (Seitenangabe lesen, Wörter zu Zeilen)

import type { OcrWord, Rect } from "../core/types";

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
/** Erkannte Wörter zu Zeilen, von oben nach unten (Rechtecke im PDF-Raum: y wächst nach oben), je Zeile von links nach rechts */
export function zeilenLage(words: OcrWord[]): OcrWord[][] {
  const rest = [...words].sort((a, b) => b.rect.y + b.rect.h - (a.rect.y + a.rect.h) || a.rect.x - b.rect.x);
  const out: OcrWord[][] = [];
  while (rest.length) {
    const first = rest.shift()!;
    const line = [first];
    const mitte = first.rect.y + first.rect.h / 2;
    for (let k = 0; k < rest.length; ) {
      const r = rest[k].rect;
      if (Math.abs(r.y + r.h / 2 - mitte) < Math.max(r.h, first.rect.h) * 0.5) line.push(...rest.splice(k, 1));
      else k++;
    }
    out.push(line.sort((a, b) => a.rect.x - b.rect.x));
  }
  return out;
}

/** Text der Zeilen (zum Kopieren und Speichern) */
export const zeilen = (words: OcrWord[]): string[] => zeilenLage(words).map((l) => l.map((w) => w.text).join(" "));

/** Schriftgröße (Geviert) und Grundlinie einer erkannten Zeile aus den Kästen der Wörter: ein Kasten reicht von der Oberkante der
 *  höchsten Buchstaben (Großbuchstaben, Ziffern, Oberlängen ≈ 0,72 Geviert; nur Kleinbuchstaben ≈ 0,52) bis zur Grundlinie bzw. zur
 *  Unterlänge (g, j, p, q, y ≈ 0,21 darunter) – Maße einer üblichen serifenlosen Schrift. */
export function ocrSchrift(line: { text: string; rect: Rect }[]): { size: number; grund: number } {
  const L = line.map((w) => {
    const oben = /[A-ZÄÖÜ0-9bdfhklt߀$%&()[\]{}/|!?]/.test(w.text) ? 0.72 : /[a-zäöüiß]/.test(w.text) ? 0.52 : 0.72;
    const unten = /[gjpqyQ,;()]/.test(w.text) ? 0.21 : 0;
    const em = w.rect.h / (oben + unten);
    return { em, grund: w.rect.y + unten * em };
  }).sort((a, b) => a.em - b.em);
  const m = L[Math.floor(L.length / 2)]!;   // Ausreißer (Satzzeichen, einzelne Buchstaben) zählen nicht
  return { size: Math.round(m.em * 10) / 10, grund: m.grund };
}

