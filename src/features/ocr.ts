// Texterkennung (OCR) für gescannte Seiten – läuft komplett offline auf dem Rechner.
// Ausbau 04.12.2026: Seiten und Sprache wählen, nur einen Bereich erkennen, Ansicht „Erkannter Text“ (Plan blass,
// Text darüber, unsichere Wörter orange/rot), Wörter per Klick berichtigen, Text kopieren oder als .txt speichern.

import { createWorker, OEM, type Worker } from "tesseract.js";
import type { Session } from "../core/session";
import type { Annot, OcrWord, PageRef, Rect } from "../core/types";
import { normRect, uid } from "../core/geometry";
import { progress, toast, modal, el, promptBox } from "../ui/dialog";
import { pickSavePathAny, writeFile } from "../core/io";
import { lernen, stufe } from "./woerter";
import { seitenLesen, zeilen } from "./ocrtext";

type OcrAnnot = Extract<Annot, { type: "ocr" }>;
const SPRACHEN = { "deu+eng": "Deutsch und Englisch", deu: "Deutsch", eng: "Englisch" } as const;
type Sprache = keyof typeof SPRACHEN;
const SPRACHE_KEY = "pdfeditor.ocr.sprache";

const worker = new Map<Sprache, Promise<Worker>>();

function getWorker(sp: Sprache): Promise<Worker> {
  let w = worker.get(sp);
  if (!w) {
    w = createWorker(sp.split("+"), OEM.LSTM_ONLY, {
      workerPath: "/tesseract/worker.min.js",
      corePath: "/tesseract",
      langPath: "/tesseract/lang",
      gzip: true,
      workerBlobURL: false,
      cacheMethod: "none",
    });
    worker.set(sp, w);
  }
  return w;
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

/** eine Seite (oder ein Bereich darin) erkennen; liefert Wörter im PDF-Raum mit ihrer Sicherheit */
async function recognize(session: Session, ref: PageRef, sp: Sprache, bereich?: Rect): Promise<OcrWord[]> {
  // 300 dpi, sehr große Pläne begrenzt
  const { canvas, vp } = await session.renderPage(ref, 300 / 72, { maxSide: 7000 });
  const w = await getWorker(sp);
  let rectangle: { left: number; top: number; width: number; height: number } | undefined;
  if (bereich) {
    const r = vp.rectToView(bereich);
    rectangle = { left: Math.max(0, Math.round(r.x)), top: Math.max(0, Math.round(r.y)), width: Math.round(r.w), height: Math.round(r.h) };
  }
  const res = await w.recognize(canvas, rectangle ? { rectangle } : {}, { blocks: true });
  const words: OcrWord[] = [];
  for (const t of collectWords(res.data)) {
    const text = (t.text ?? "").trim();
    // reines Rauschen (Striche, Punkte aus der Zeichnung) weglassen, unsichere Wörter behalten und markieren
    if (!text || (t.confidence < 20 && !/[\p{L}\d]{2}/u.test(text))) continue;
    const a = vp.toPdf({ x: t.bbox.x0, y: t.bbox.y0 });
    const b = vp.toPdf({ x: t.bbox.x1, y: t.bbox.y1 });
    words.push({ text, rect: normRect(a, b), c: Math.round(t.confidence) });
  }
  return words;
}

const ocrOf = (session: Session, pageId: string) => session.annotsOf(pageId).find((a): a is OcrAnnot => a.type === "ocr");

/** Wie viele Wörter einer Liste sind unsicher? */
const unsicher = (words: OcrWord[]) => words.filter((w) => stufe(w)).length;

export interface OcrHooks {
  /** Ansicht „Erkannter Text“ einschalten */
  zeigen(): void;
  /** Werkzeug „Bereich aufziehen“ wählen */
  bereich(): void;
}

export async function runOcr(session: Session, currentIndex: number, hooks: OcrHooks) {
  const n = session.state.pages.length;
  let sp = (localStorage.getItem(SPRACHE_KEY) as Sprache) || "deu+eng";
  if (!(sp in SPRACHEN)) sp = "deu+eng";
  const radio = (name: string, value: string, text: string, an: boolean) => {
    const i = el("input", { type: "radio", name, value });
    i.checked = an;
    return el("label", { class: "check" }, i, el("span", {}, text));
  };
  const von = el("input", { type: "text", placeholder: "z. B. 1-3, 5", class: "ocr-von" });
  const ueber = el("input", { type: "checkbox" });
  ueber.checked = true;
  const body = el(
    "div",
    { class: "ocr-dlg" },
    el("p", {}, "Macht gescannte Seiten durchsuchbar und kopierbar. Danach zeigt die Ansicht „Erkannter Text“, was gelesen wurde – unsichere Wörter orange, sehr unsichere rot; ein Klick darauf berichtigt sie."),
    el("div", { class: "ocr-g" }, el("b", {}, "Seiten"),
      radio("ocrS", "cur", `Aktuelle Seite (${currentIndex + 1})`, false),
      radio("ocrS", "all", `Alle Seiten (${n})`, true),
      el("label", { class: "check" }, (() => { const r = el("input", { type: "radio", name: "ocrS", value: "von" }); von.addEventListener("focus", () => (r.checked = true)); return r; })(), el("span", {}, "Seiten "), von),
      el("label", { class: "check" }, ueber, el("span", {}, "Seiten überspringen, die schon Text enthalten"))),
    el("div", { class: "ocr-g" }, el("b", {}, "Sprache"), ...Object.entries(SPRACHEN).map(([k, t]) => radio("ocrL", k, t, k === sp))),
  );
  const wahl = await modal<"" | "go" | "bereich">({
    title: "Texterkennung",
    body,
    buttons: [
      { label: "Abbrechen", value: "" },
      { label: "Bereich aufziehen …", value: "bereich" },
      { label: "Erkennen", value: "go", primary: true },
    ],
    cancelValue: "",
    validate: (v) => {
      if (v !== "go") return true;
      const s = (body.querySelector<HTMLInputElement>("input[name=ocrS]:checked"))?.value;
      if (s === "von" && !seitenLesen(von.value, n)) {
        toast(`Seiten bitte als „1-3, 5“ angeben (1 bis ${n}).`, "error");
        return false;
      }
      return true;
    },
  });
  if (!wahl) return;
  sp = (body.querySelector<HTMLInputElement>("input[name=ocrL]:checked")?.value as Sprache) ?? sp;
  localStorage.setItem(SPRACHE_KEY, sp);
  if (wahl === "bereich") {
    hooks.bereich();
    return;
  }
  const s = body.querySelector<HTMLInputElement>("input[name=ocrS]:checked")!.value;
  const all = session.state.pages;
  const pages = s === "cur" ? [all[currentIndex]].filter(Boolean) : s === "von" ? seitenLesen(von.value, n)!.map((i) => all[i - 1]) : all;
  const todo: PageRef[] = [];
  for (const ref of all) {
    if (ref.src === -1) continue;
    const runs = await session.text(ref);
    const text = runs.map((r) => r.text).join(" ");
    // echter Text des PDFs ist richtig geschrieben: füttert die Wortliste für die Prüfung
    if (text.length > 20) lernen(text);
    if (!pages.includes(ref)) continue;
    if (ueber.checked && s !== "cur" && text.length > 20) continue;
    todo.push(ref);
  }
  if (!todo.length) {
    toast("Alle gewählten Seiten enthalten schon Text – nichts zu tun.", "info");
    return;
  }
  const prog = progress("Texterkennung");
  const results: Record<string, OcrWord[]> = {};
  try {
    prog.set(0, todo.length, "Texterkennung wird gestartet …");
    await getWorker(sp);
    for (let i = 0; i < todo.length; i++) {
      if (prog.cancelled) break;
      const ref = todo[i];
      prog.set(i, todo.length, `Seite ${all.indexOf(ref) + 1} wird gelesen (${i + 1} von ${todo.length}) …`);
      results[ref.id] = await recognize(session, ref, sp);
    }
  } catch (e) {
    prog.close();
    worker.delete(sp);
    toast("Texterkennung fehlgeschlagen: " + String(e), "error");
    return;
  }
  prog.close();
  const ids = Object.keys(results);
  if (!ids.length) return;
  // in einem Schritt übernehmen (ein Rückgängig)
  session.update((st) => {
    const annots = { ...st.annots };
    for (const id of ids) {
      const rest = (annots[id] ?? []).filter((a) => a.type !== "ocr");
      annots[id] = results[id].length ? [...rest, { id: uid("ocr"), type: "ocr", words: results[id] }] : rest;
    }
    return { ...st, annots };
  });
  const words = ids.flatMap((id) => results[id]);
  const u = unsicher(words);
  hooks.zeigen();
  toast(`${ids.length} Seite(n) erkannt, ${words.length} Wörter${u ? ` – ${u} unsicher (orange/rot), ein Klick darauf berichtigt` : ""}. Beim Speichern wird der Text eingebettet.`, "ok", u ? 6000 : 3500);
}

/** nur einen aufgezogenen Bereich erkennen: ersetzt dort die erkannten Wörter und kopiert den Text */
export async function ocrBereich(session: Session, ref: PageRef, bereich: Rect, hooks: Pick<OcrHooks, "zeigen">) {
  if (bereich.w < 3 || bereich.h < 3) return;
  let sp = (localStorage.getItem(SPRACHE_KEY) as Sprache) || "deu+eng";
  if (!(sp in SPRACHEN)) sp = "deu+eng";
  const prog = progress("Texterkennung", false);
  prog.set(0, 1, "Bereich wird gelesen …");
  let neu: OcrWord[];
  try {
    neu = await recognize(session, ref, sp, bereich);
  } catch (e) {
    worker.delete(sp);
    toast("Texterkennung fehlgeschlagen: " + String(e), "error");
    return;
  } finally {
    prog.close();
  }
  const drin = (r: Rect) => {
    const x = r.x + r.w / 2, y = r.y + r.h / 2;
    return x >= bereich.x && x <= bereich.x + bereich.w && y >= bereich.y && y <= bereich.y + bereich.h;
  };
  session.update((st) => {
    const list = st.annots[ref.id] ?? [];
    const alt = list.find((a): a is OcrAnnot => a.type === "ocr");
    const words = [...(alt?.words.filter((w) => !drin(w.rect)) ?? []), ...neu];
    const rest = list.filter((a) => a.type !== "ocr");
    return { ...st, annots: { ...st.annots, [ref.id]: words.length ? [...rest, { id: alt?.id ?? uid("ocr"), type: "ocr", words }] : rest } };
  });
  hooks.zeigen();
  const text = zeilen(neu).join("\n");
  if (!text) {
    toast("In diesem Bereich wurde kein Text erkannt.", "info");
    return;
  }
  await navigator.clipboard.writeText(text).catch(() => undefined);
  const u = unsicher(neu);
  toast(`${neu.length} Wörter erkannt und in die Zwischenablage kopiert${u ? ` – ${u} unsicher` : ""}.`, "ok", 4000);
}

/** erkanntes Wort berichtigen (Klick in der Ansicht „Erkannter Text“); leer = Wort entfernen */
export async function wortBerichtigen(session: Session, pageId: string, i: number) {
  const a = ocrOf(session, pageId);
  const w = a?.words[i];
  if (!a || !w) return;
  const sicher = w.c === undefined ? "" : w.c >= 100 ? " (bestätigt)" : ` (Sicherheit ${w.c} %)`;
  const text = await promptBox("Erkanntes Wort", `Richtig geschrieben${sicher} – leer lassen entfernt das Wort`, w.text);
  if (text === null) return;
  const t = text.trim();
  const words = t ? a.words.map((x, k) => (k === i ? { ...x, text: t, c: 100 } : x)) : a.words.filter((_, k) => k !== i);
  if (t) lernen(t);
  session.replaceAnnot(pageId, { ...a, words });
}

/** Text aller Seiten mit Erkennung, je Seite mit Überschrift */
function seitenText(session: Session, refs: PageRef[]) {
  const teile: string[] = [];
  for (const ref of refs) {
    const a = ocrOf(session, ref.id);
    if (a?.words.length) teile.push((refs.length > 1 ? `--- Seite ${session.state.pages.indexOf(ref) + 1} ---\n` : "") + zeilen(a.words).join("\n"));
  }
  return teile.join("\n\n");
}

export const hatOcr = (session: Session) => session.state.pages.some((p) => !!ocrOf(session, p.id)?.words.length);

export async function textKopieren(session: Session, ref: PageRef | undefined) {
  const text = ref ? seitenText(session, [ref]) : "";
  if (!text) {
    toast("Auf dieser Seite gibt es keinen erkannten Text.", "info");
    return;
  }
  await navigator.clipboard.writeText(text);
  toast("Erkannter Text der Seite kopiert", "info", 1500);
}

export async function textSpeichern(session: Session) {
  const text = seitenText(session, session.state.pages);
  if (!text) {
    toast("Es gibt noch keinen erkannten Text.", "info");
    return;
  }
  const path = await pickSavePathAny(session.name.replace(/\.pdf$/i, "") + ".txt");
  if (!path) return;
  await writeFile(path, new TextEncoder().encode(text.replace(/\n/g, "\r\n")));
  toast("Text gespeichert");
}
