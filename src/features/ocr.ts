// Texterkennung (OCR) für gescannte Seiten – läuft komplett offline auf dem Rechner

import { createWorker, OEM, type Worker } from "tesseract.js";
import type { Session } from "../core/session";
import type { OcrWord, PageRef } from "../core/types";
import { normRect, uid } from "../core/geometry";
import { progress, toast, modal, el } from "../ui/dialog";

let worker: Promise<Worker> | null = null;

function getWorker(): Promise<Worker> {
  worker ??= createWorker(["deu", "eng"], OEM.LSTM_ONLY, {
    workerPath: "/tesseract/worker.min.js",
    corePath: "/tesseract",
    langPath: "/tesseract/lang",
    gzip: true,
    workerBlobURL: false,
    cacheMethod: "none",
  });
  return worker;
}

interface TWord {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

function collectWords(data: any): TWord[] {
  if (Array.isArray(data.words) && data.words.length) return data.words;
  const out: TWord[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) for (const w of l.words ?? []) out.push(w);
  return out;
}

/** eine Seite erkennen; liefert Wörter im PDF-Raum */
async function recognizePage(session: Session, ref: PageRef): Promise<OcrWord[]> {
  // 300 dpi, sehr große Pläne begrenzt
  const { canvas, vp } = await session.renderPage(ref, 300 / 72, { maxSide: 7000 });
  const w = await getWorker();
  const res = await w.recognize(canvas, {}, { blocks: true });
  const words: OcrWord[] = [];
  for (const t of collectWords(res.data)) {
    const text = (t.text ?? "").trim();
    if (!text || t.confidence < 35) continue;
    const a = vp.toPdf({ x: t.bbox.x0, y: t.bbox.y0 });
    const b = vp.toPdf({ x: t.bbox.x1, y: t.bbox.y1 });
    words.push({ text, rect: normRect(a, b) });
  }
  return words;
}

export async function runOcr(session: Session, currentIndex: number) {
  const scope = await modal<"" | "current" | "all">({
    title: "Texterkennung",
    body: el(
      "div",
      {},
      el("p", {}, "Macht gescannte Seiten durchsuchbar und kopierbar. Der erkannte Text wird unsichtbar unter das Bild gelegt; das Aussehen der Seite ändert sich nicht."),
      el("p", { class: "muted" }, "Sprachen: Deutsch und Englisch. Seiten, die schon Text enthalten, werden übersprungen."),
    ),
    buttons: [
      { label: "Abbrechen", value: "" },
      { label: "Nur aktuelle Seite", value: "current" },
      { label: "Alle Seiten", value: "all", primary: true },
    ],
    cancelValue: "",
  });
  if (!scope) return;
  const pages = scope === "current" ? [session.state.pages[currentIndex]].filter(Boolean) : session.state.pages;
  const todo: PageRef[] = [];
  for (const ref of pages) {
    if (ref.src === -1) continue;
    const runs = await session.text(ref);
    const chars = runs.reduce((n, r) => n + r.text.length, 0);
    if (scope === "all" && chars > 20) continue;
    todo.push(ref);
  }
  if (!todo.length) {
    toast("Alle Seiten enthalten schon Text – nichts zu tun.", "info");
    return;
  }
  const prog = progress("Texterkennung");
  const results: Record<string, OcrWord[]> = {};
  try {
    prog.set(0, todo.length, "Texterkennung wird gestartet …");
    await getWorker();
    for (let i = 0; i < todo.length; i++) {
      if (prog.cancelled) break;
      const ref = todo[i];
      const n = session.state.pages.indexOf(ref) + 1;
      prog.set(i, todo.length, `Seite ${n} wird gelesen (${i + 1} von ${todo.length}) …`);
      results[ref.id] = await recognizePage(session, ref);
    }
  } catch (e) {
    prog.close();
    worker = null;
    toast("Texterkennung fehlgeschlagen: " + String(e), "error");
    return;
  }
  prog.close();
  const ids = Object.keys(results);
  if (!ids.length) return;
  // in einem Schritt übernehmen (ein Rückgängig)
  session.update((s) => {
    const annots = { ...s.annots };
    for (const id of ids) {
      const rest = (annots[id] ?? []).filter((a) => a.type !== "ocr");
      annots[id] = results[id].length ? [...rest, { id: uid("ocr"), type: "ocr", words: results[id] }] : rest;
    }
    return { ...s, annots };
  });
  const words = ids.reduce((n, id) => n + results[id].length, 0);
  toast(`${ids.length} Seite(n) erkannt, ${words} Wörter. Beim Speichern wird der Text eingebettet.`);
}
