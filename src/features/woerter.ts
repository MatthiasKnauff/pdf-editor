// Wie sicher ist ein erkanntes Wort? (Texterkennung, Wunsch 04.12.2026)
// Zwei Proben: die Sicherheit, die die Erkennung selbst meldet, und eine eigene Wortliste. Die Liste lernt ohne fremdes
// Wörterbuch (Lizenz): aus dem echten Text jedes geöffneten PDFs (Textebene, also richtig geschrieben – eure Fachwörter)
// und aus jedem Wort, das jemand in der Ansicht „Erkannter Text“ bestätigt oder berichtigt.

import type { OcrWord } from "../core/types";

const KEY = "pdfeditor.woerter";
const MAX = 60000;
let liste: Set<string> | null = null;
let schreiben = 0;

const norm = (w: string) => w.toLowerCase().replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, "");

function laden(): Set<string> {
  if (!liste) {
    try {
      liste = new Set(JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[]);
    } catch {
      liste = new Set();
    }
  }
  return liste;
}

function merken() {
  clearTimeout(schreiben);
  schreiben = window.setTimeout(() => {
    const l = [...laden()];
    localStorage.setItem(KEY, JSON.stringify(l.slice(Math.max(0, l.length - MAX))));
  }, 1000);
}

/** Wörter in die Liste aufnehmen (Text eines PDFs, bestätigte Wörter) */
export function lernen(text: string) {
  const l = laden();
  const vorher = l.size;
  for (const roh of text.split(/\s+/)) {
    const w = norm(roh);
    if (w.length >= 3 && /^\p{L}+(-\p{L}+)*$/u.test(w)) l.add(w);
  }
  if (l.size !== vorher) merken();
}

/** Zahlen, Maße, Achsen, Plannummern, Kürzel: prüft die Wortliste nicht */
const technisch = (w: string) => /\d/.test(w) || /^[A-ZÄÖÜ]{1,6}$/.test(w) || w.length < 3;

export type Stufe = "rot" | "orange" | null;

/** rot = sehr unsicher, orange = unsicher, null = sicher. Ein unbekanntes Wort braucht mehr Sicherheit als ein bekanntes –
 *  die Wortliste beginnt leer, darum zählt „unbekannt“ allein noch nicht als Fehler. */
export function stufe(w: OcrWord): Stufe {
  const c = w.c ?? 100;
  if (c >= 100) return null;
  if (c < 55) return "rot";
  const roh = w.text.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, "");
  const bekannt = technisch(roh) || laden().has(norm(roh));
  if (bekannt) return c < 70 ? "orange" : null;
  return c < 75 ? "rot" : c < 90 ? "orange" : null;
}

/** für Tests */
export const _intern = { norm, technisch, zuruecksetzen: () => (liste = new Set()) };
