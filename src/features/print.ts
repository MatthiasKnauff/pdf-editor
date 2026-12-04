// Druckdialog: Drucker, Papier, Seiten, Größe (maßstabsgetreu für Pläne), Vorschau.
// Gedruckt wird über Windows; PDFium zeichnet die Seiten direkt auf den Drucker.

import { invoke } from "@tauri-apps/api/core";
import type { Session } from "../core/session";
import type { PageRef, Rect } from "../core/types";
import { PDFDocument } from "pdf-lib";
import { exportPdf, ExportError } from "../core/exporter";
import { unprotectPdf } from "../core/engine";
import { parseRange } from "../core/pages";
import { normRect } from "../core/geometry";
import { el, modal, progress, toast } from "../ui/dialog";
import { STUFEN, pixelPdf, vektorPdf, type Stufe } from "./pdfausgabe";
import { baseName, pickSavePath, writeFile } from "../core/io";

interface Printer {
  name: string;
  default: boolean;
}
interface Paper {
  id: number;
  name: string;
  w: number; // mm, Hochformat
  h: number;
}
interface PrinterInfo {
  papers: Paper[];
  paper: number;
}

type Scale = "fit" | "actual" | "shrink";
/** Papierausrichtung: automatisch je Seite oder fest */
type Orient = "auto" | "portrait" | "landscape";
const PREFS = "pdfeditor.print";

const ALS_PDF = "*pdf*";
interface Prefs {
  printer?: string;
  pdfArt?: "vektor" | "pixel";
  stufe?: Stufe;
  maxMb?: number;
  scale: Scale;
  orient: Orient;
  annots: boolean;
  gray: boolean;
}

function loadPrefs(): Prefs {
  try {
    return { scale: "fit", orient: "auto", annots: true, gray: false, ...JSON.parse(localStorage.getItem(PREFS) ?? "{}") };
  } catch {
    return { scale: "fit", orient: "auto", annots: true, gray: false };
  }
}

/** Seite (in mm, nach Drehung) auf einem Blatt platzieren – wie im Rust-Teil */
function placeMm(pw: number, ph: number, paperW: number, paperH: number, scale: Scale, orient: Orient, margin = 4) {
  const landscape = orient === "auto" ? pw > ph : orient === "landscape";
  const [W, H] = landscape ? [Math.max(paperW, paperH), Math.min(paperW, paperH)] : [Math.min(paperW, paperH), Math.max(paperW, paperH)];
  const fit = Math.min((W - 2 * margin) / pw, (H - 2 * margin) / ph);
  const f = scale === "actual" ? 1 : scale === "shrink" ? Math.min(1, fit) : fit;
  return { W, H, w: pw * f, h: ph * f, factor: f, tooBig: scale === "actual" && (pw > W + 0.5 || ph > H + 0.5) };
}

export interface PrintContext {
  session: Session;
  currentIndex: number;
  selectedIds: string[];
  preview: (ref: PageRef) => Promise<HTMLCanvasElement | null>;
  /** gerade sichtbarer Ausschnitt der aktuellen Seite (PDF-Raum) */
  visible: { index: number; rect: Rect } | null;
}

export async function printDocument(ctx: PrintContext) {
  const { session } = ctx;
  if (!session.mayPrint) {
    toast("Der Ersteller dieses PDFs hat das Drucken nicht erlaubt.", "info");
    return;
  }
  const pages = session.state.pages;
  const prefs = loadPrefs();

  let printers: Printer[] = [];
  try {
    printers = await invoke<Printer[]>("print_printers");
  } catch (e) {
    toast(String(e), "error");
  }

  // ---- Bedienelemente ----
  const printerSel = el("select", {}) as HTMLSelectElement;
  // als PDF-Datei speichern (Wunsch 04.12.2026): Vektor wie das Original oder Pixel in drei Stufen, wahlweise mit Höchstgröße
  printerSel.append(el("option", { value: ALS_PDF }, "Als PDF-Datei speichern"));
  for (const p of printers) printerSel.append(el("option", { value: p.name }, p.name + (p.default ? " (Standard)" : "")));
  const preferred = printers.find((p) => p.name === prefs.printer) ?? printers.find((p) => p.default) ?? printers[0];
  if (prefs.printer === ALS_PDF) printerSel.value = ALS_PDF;
  else if (preferred) printerSel.value = preferred.name;
  const propsBtn = el("button", { class: "btn small", type: "button" }, "Eigenschaften …");
  const paperSel = el("select", {}) as HTMLSelectElement;
  const orientSel = el("select", {}, el("option", { value: "auto", title: "Hoch oder quer, je nach Seite" }, "Automatisch"), el("option", { value: "portrait" }, "Hochformat"), el("option", { value: "landscape" }, "Querformat")) as HTMLSelectElement;
  orientSel.value = prefs.orient;
  const copies = el("input", { type: "number", min: "1", max: "999", value: "1", class: "num" }) as HTMLInputElement;
  const collate = el("input", { type: "checkbox" }) as HTMLInputElement;
  collate.checked = true;

  const radio = (name: string, value: string, label: string, checked = false, extra?: HTMLElement) => {
    const r = el("input", { type: "radio", name, value }) as HTMLInputElement;
    r.checked = checked;
    return el("label", { class: "opt" }, r, " ", label, ...(extra ? [extra] : []));
  };
  const rangeInput = el("input", { type: "text", placeholder: "z. B. 1-3, 5", class: "range" }) as HTMLInputElement;
  const sel = ctx.selectedIds.length > 1 ? ctx.selectedIds : [];
  const pageOpts = el(
    "div",
    { class: "opts" },
    radio("pages", "all", `Alle Seiten (${pages.length})`, true),
    radio("pages", "current", `Aktuelle Seite (${ctx.currentIndex + 1})`),
    ...(sel.length ? [radio("pages", "selected", `Ausgewählte Seiten (${sel.length})`)] : []),
    radio("pages", "range", "Seiten: ", false, rangeInput),
    ...(ctx.visible ? [radio("pages", "view", `Sichtbarer Bereich (Seite ${ctx.visible.index + 1}, wie gerade gezoomt)`)] : []),
  );
  const viewMode = () => (pageOpts.querySelector('input[name="pages"]:checked') as HTMLInputElement).value === "view";
  rangeInput.addEventListener("focus", () => ((pageOpts.querySelector('input[value="range"]') as HTMLInputElement).checked = true));

  const scaleOpts = el(
    "div",
    { class: "opts" },
    radio("scale", "fit", "An Papier anpassen", prefs.scale === "fit"),
    radio("scale", "actual", "Tatsächliche Größe (maßstabsgetreu)", prefs.scale === "actual"),
    radio("scale", "shrink", "Nur große Seiten verkleinern", prefs.scale === "shrink"),
  );
  const annots = el("input", { type: "checkbox" }) as HTMLInputElement;
  annots.checked = prefs.annots;
  const gray = el("input", { type: "checkbox" }) as HTMLInputElement;
  gray.checked = prefs.gray;
  const error = el("div", { class: "print-error" });
  const pdfArt = el("div", { class: "opts" }, radio("pdfart", "vektor", "Vektor – wie das Original (scharf, durchsuchbar)", prefs.pdfArt !== "pixel"), radio("pdfart", "pixel", "Pixel – jede Seite als Bild"));
  const stufen = el("div", { class: "opts" }, ...STUFEN.map((x) => radio("stufe", x.wert, `${x.titel} · ${x.dpi} dpi`, (prefs.stufe ?? "mittel") === x.wert)));
  const maxMb = el("input", { type: "number", min: "0.5", step: "0.5", placeholder: "ohne", class: "num", value: prefs.maxMb ? String(prefs.maxMb) : "" }) as HTMLInputElement;
  const istPdf = () => printerSel.value === ALS_PDF;
  const pixel = () => (pdfArt.querySelector('input[name="pdfart"]:checked') as HTMLInputElement).value === "pixel";
  const stufe = () => (stufen.querySelector('input[name="stufe"]:checked') as HTMLInputElement).value as Stufe;

  // ---- Vorschau ----
  const canvas = el("canvas", { class: "print-preview" }) as HTMLCanvasElement;
  const hinweis = el("div", { class: "muted print-hint" }, "Ausschnitt: ziehen verschiebt, Mausrad zoomt");
  const info = el("div", { class: "muted print-info" });
  const prevBtn = el("button", { class: "btn small", type: "button" }, "‹");
  const nextBtn = el("button", { class: "btn small", type: "button" }, "›");
  const navLabel = el("span", { class: "muted" });
  let previewPos = 0;
  // „Sichtbarer Bereich“: der Ausschnitt lässt sich in der Vorschau verschieben (ziehen) und zoomen (Mausrad) – in Punkt der Ansicht
  const vpCut = ctx.visible ? session.viewport(pages[ctx.visible.index], 1) : null;
  let vcut: Rect | null = ctx.visible && vpCut ? vpCut.rectToView(ctx.visible.rect) : null;
  let lay: { x: number; y: number; w: number; h: number; cut: Rect } | null = null;
  let scharf: { key: string; c: HTMLCanvasElement } | null = null;
  let scharfTimer = 0;
  const cutPdf = (): Rect | null => (vcut && vpCut ? normRect(vpCut.toPdf({ x: vcut.x, y: vcut.y }), vpCut.toPdf({ x: vcut.x + vcut.w, y: vcut.y + vcut.h })) : null);
  const klemmen = (r: Rect): Rect => {
    if (!vpCut) return r;
    const w = Math.min(r.w, vpCut.width), h = Math.min(r.h, vpCut.height);
    return { x: Math.max(0, Math.min(vpCut.width - w, r.x)), y: Math.max(0, Math.min(vpCut.height - h, r.y)), w, h };
  };

  let printerInfo: PrinterInfo | null = null;
  const loadPrinter = async () => {
    paperSel.replaceChildren();
    printerInfo = null;
    if (!printerSel.value || istPdf()) {
      sichtbarkeit();
      paperSel.append(el("option", { value: "0" }, "A4"));
      void drawPreview();
      return;
    }
    sichtbarkeit();
    try {
      printerInfo = await invoke<PrinterInfo>("print_info", { printer: printerSel.value });
      const cur = printerInfo.papers.find((p) => p.id === printerInfo!.paper);
      paperSel.append(el("option", { value: "0" }, `Wie im Drucker eingestellt${cur ? ` (${cur.name})` : ""}`));
      for (const p of printerInfo.papers) paperSel.append(el("option", { value: String(p.id) }, `${p.name}  (${Math.round(p.w)} × ${Math.round(p.h)} mm)`));
    } catch (e) {
      error.textContent = String(e);
    }
    void drawPreview();
  };

  const selectedPages = (): number[] | null => {
    const v = (pageOpts.querySelector('input[name="pages"]:checked') as HTMLInputElement).value;
    if (v === "current") return [ctx.currentIndex];
    if (v === "view" && ctx.visible) return [ctx.visible.index];
    if (v === "selected") return sel.map((id) => pages.findIndex((p) => p.id === id)).filter((i) => i >= 0);
    if (v === "range") return parseRange(rangeInput.value, pages.length);
    return pages.map((_, i) => i);
  };
  const scaleValue = () => (scaleOpts.querySelector('input[name="scale"]:checked') as HTMLInputElement).value as Scale;
  const paperMm = (): { w: number; h: number; name: string } => {
    const id = Number(paperSel.value || 0) || printerInfo?.paper || 0;
    const p = printerInfo?.papers.find((x) => x.id === id);
    return p ? { w: p.w, h: p.h, name: p.name } : { w: 210, h: 297, name: "A4" };
  };

  const drawPreview = async () => {
    const list = selectedPages();
    error.textContent = list === null ? "Bitte einen gültigen Seitenbereich angeben, z. B. 1-3, 5" : "";
    const ctx2 = canvas.getContext("2d")!;
    const cw = (canvas.width = 520);
    const ch = (canvas.height = 520);
    ctx2.fillStyle = "#e8e8e8";
    ctx2.fillRect(0, 0, cw, ch);
    if (!list?.length) {
      info.textContent = "";
      return;
    }
    previewPos = Math.min(previewPos, list.length - 1);
    navLabel.textContent = `Seite ${previewPos + 1} von ${list.length}`;
    const ref = pages[list[previewPos]];
    const vp = session.viewport(ref, 1);
    // Ausschnitt in Punkt der Ansicht (bei „Sichtbarer Bereich“), sonst die ganze Seite
    const cut = viewMode() && vcut ? vcut : { x: 0, y: 0, w: vp.width, h: vp.height };
    const pw = (cut.w * 25.4) / 72;
    const ph = (cut.h * 25.4) / 72;
    const paper = paperMm();
    const pl = placeMm(pw, ph, paper.w, paper.h, scaleValue(), orientSel.value as Orient);
    const k = Math.min((cw - 30) / pl.W, (ch - 30) / pl.H);
    const ox = (cw - pl.W * k) / 2;
    const oy = (ch - pl.H * k) / 2;
    ctx2.fillStyle = "#fff";
    ctx2.shadowColor = "rgba(0,0,0,.25)";
    ctx2.shadowBlur = 8;
    ctx2.fillRect(ox, oy, pl.W * k, pl.H * k);
    ctx2.shadowBlur = 0;
    // kleiner Ausschnitt: schärferes Bild der Seite (erst wenn Ziehen/Zoomen ruht), sonst die Vorschau der Ansicht
    const key = `${ref.id}:${Math.round(vp.width / cut.w)}`;
    const img = scharf?.key === key ? scharf.c : await ctx.preview(ref);
    if (viewMode() && cut.w < vp.width * 0.6 && scharf?.key !== key) {
      clearTimeout(scharfTimer);
      scharfTimer = window.setTimeout(async () => {
        const { canvas: c } = await session.renderPage(ref, Math.min(12, (2 * 520) / cut.w), { maxSide: 6000 });
        scharf = { key, c };
        void drawPreview();
      }, 250);
    }
    const x = ox + ((pl.W - pl.w) / 2) * k;
    const y = oy + ((pl.H - pl.h) / 2) * k;
    lay = { x, y, w: pl.w * k, h: pl.h * k, cut };
    ctx2.save();
    ctx2.beginPath();
    ctx2.rect(ox, oy, pl.W * k, pl.H * k);
    ctx2.clip();
    if (img) {
      if (gray.checked) ctx2.filter = "grayscale(1)";
      const sx = img.width / vp.width;
      ctx2.drawImage(img, cut.x * sx, cut.y * sx, cut.w * sx, cut.h * sx, x, y, pl.w * k, pl.h * k);
      ctx2.filter = "none";
    }
    ctx2.strokeStyle = "#bbb";
    ctx2.strokeRect(x, y, pl.w * k, pl.h * k);
    ctx2.restore();
    const pct = Math.round(pl.factor * 100);
    info.textContent = `Papier ${paper.name} ${pl.W > pl.H ? "quer" : "hoch"} · Seite ${Math.round(pw)} × ${Math.round(ph)} mm · Druck ${pct} %`;
    if (pl.tooBig) error.textContent = `Seite ${list[previewPos] + 1} ist größer als das Papier und wird in tatsächlicher Größe abgeschnitten.`;
  };

  // Ausschnitt verschieben und zoomen (nur bei „Sichtbarer Bereich“)
  const imBild = (e: MouseEvent) => {
    const r = canvas.getBoundingClientRect(), f = canvas.width / r.width;
    return { x: (e.clientX - r.left) * f, y: (e.clientY - r.top) * f };
  };
  let zug: { x: number; y: number; cut: Rect } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (!viewMode() || !vcut || !lay || e.button !== 0) return;
    zug = { ...imBild(e), cut: vcut };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add("zieht");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!zug || !lay) return;
    const p = imBild(e), k = lay.cut.w / lay.w;
    vcut = klemmen({ ...zug.cut, x: zug.cut.x - (p.x - zug.x) * k, y: zug.cut.y - (p.y - zug.y) * k });
    void drawPreview();
  });
  const loslassen = () => ((zug = null), canvas.classList.remove("zieht"));
  canvas.addEventListener("pointerup", loslassen);
  canvas.addEventListener("pointercancel", loslassen);
  canvas.addEventListener("wheel", (e) => {
    if (!viewMode() || !vcut || !lay || !vpCut) return;
    e.preventDefault();
    const p = imBild(e), k = lay.cut.w / lay.w;
    // Punkt unter der Maus bleibt stehen
    const px = lay.cut.x + (p.x - lay.x) * k, py = lay.cut.y + (p.y - lay.y) * k;
    const f = e.deltaY > 0 ? 1.15 : 1 / 1.15;
    const w = Math.max(20, Math.min(vpCut.width, vpCut.height * (vcut.w / vcut.h), vcut.w * f)), h = (w * vcut.h) / vcut.w;
    vcut = klemmen({ x: px - (px - vcut.x) * (w / vcut.w), y: py - (py - vcut.y) * (h / vcut.h), w, h });
    void drawPreview();
  }, { passive: false });
  const schiebbar = () => {
    canvas.classList.toggle("schiebbar", viewMode());
    hinweis.hidden = !viewMode();
  };
  for (const e of [pageOpts, scaleOpts]) e.addEventListener("change", schiebbar);

  for (const e of [paperSel, orientSel, copies, rangeInput, gray]) e.addEventListener("input", () => void drawPreview());
  for (const e of [pageOpts, scaleOpts]) e.addEventListener("change", () => void drawPreview());
  printerSel.addEventListener("change", () => void loadPrinter());
  prevBtn.onclick = () => {
    previewPos = Math.max(0, previewPos - 1);
    void drawPreview();
  };
  nextBtn.onclick = () => {
    previewPos++;
    void drawPreview();
  };
  propsBtn.onclick = async () => {
    try {
      if (await invoke<boolean>("print_properties", { printer: printerSel.value })) await loadPrinter();
    } catch (e) {
      error.textContent = String(e);
    }
  };

  const row = (label: string, ...c: (Node | string)[]) => el("div", { class: "prow" }, el("span", { class: "plabel" }, label), el("div", { class: "pctl" }, ...c));
  const zPapier = row("Papier", paperSel, orientSel), zKopien = row("Kopien", copies, el("label", { class: "opt" }, collate, " sortieren")), zGroesse = row("Größe", scaleOpts);
  const zArt = row("PDF als", pdfArt), zStufe = row("Bildgröße", stufen, el("label", { class: "opt" }, "höchstens ", maxMb, " MB"));
  function sichtbarkeit() {
    for (const z of [zPapier, zKopien, zGroesse, propsBtn]) z.hidden = istPdf();
    zArt.hidden = !istPdf();
    zStufe.hidden = !istPdf() || !pixel();
    const k = body.closest(".dlg")?.querySelector<HTMLButtonElement>(".dlg-foot .btn.primary");
    if (k) k.textContent = istPdf() ? "Speichern …" : "Drucken";
  }
  pdfArt.addEventListener("change", sichtbarkeit);
  const left = el(
    "div",
    { class: "print-left" },
    row("Drucker", printerSel, propsBtn),
    ...(printers.length ? [] : [el("div", { class: "print-error" }, "Kein Drucker gefunden – zum Drucken bitte in Windows einen Drucker einrichten. Als PDF-Datei speichern geht.")]),
    zPapier,
    zKopien,
    zArt,
    zStufe,
    row("Seiten", pageOpts),
    zGroesse,
    row("", el("label", { class: "opt" }, annots, " Kommentare, Stempel und Unterschriften drucken"), el("label", { class: "opt" }, gray, " Graustufen")),
    error,
  );
  schiebbar();
  const right = el("div", { class: "print-right" }, canvas, el("div", { class: "row" }, prevBtn, navLabel, nextBtn), info, hinweis);
  const body = el("div", { class: "print-dlg" }, left, right);

  const ok = await modal({
    title: "Drucken",
    body,
    wide: true,
    buttons: [
      { label: "Abbrechen", value: false },
      { label: "Drucken", value: true, primary: true },
    ],
    cancelValue: false,
    onOpen: () => void loadPrinter(),
    validate: () => {
      const list = selectedPages();
      if (!printerSel.value) error.textContent = "Kein Drucker ausgewählt.";
      else if (istPdf() && maxMb.value && !(Number(maxMb.value) >= 0.5)) error.textContent = "Höchstgröße: mindestens 0,5 MB – oder leer lassen.";
      else if (!list?.length) error.textContent = "Bitte einen gültigen Seitenbereich angeben, z. B. 1-3, 5";
      else return true;
      return false;
    },
  });
  if (!ok) return;

  const list = selectedPages()!;
  if (istPdf()) return void alsPdfSpeichern(list);
  const job = {
    printer: printerSel.value,
    title: session.name || "PDF",
    pages: list,
    copies: Math.max(1, Math.min(999, parseInt(copies.value, 10) || 1)),
    collate: collate.checked,
    scale: scaleValue(),
    orientation: orientSel.value as Orient,
    paper: Number(paperSel.value || 0),
    gray: gray.checked,
  };
  try {
    localStorage.setItem(PREFS, JSON.stringify({ ...loadPrefs(), printer: job.printer, scale: job.scale, orient: job.orientation, annots: annots.checked, gray: job.gray }));
  } catch {
    /* egal */
  }

  async function druckBytes(): Promise<Uint8Array> {
    // schreibgeschützte Dokumente unverändert (nur für den Druck entschlüsselt, nichts wird gespeichert)
    let bytes = session.readOnly
      ? await unprotectPdf(session.sources[0].bytes, session.openPassword)
      : await exportPdf(await session.exportSources({ forPrint: true }), session.state, { skipAnnots: !annots.checked });
    const cr = cutPdf();
    if (viewMode() && ctx.visible && cr) bytes = await cropPage(bytes, ctx.visible.index, cr);
    return bytes;
  }
  async function alsPdfSpeichern(seiten: number[]) {
    const mb = Number(maxMb.value) || undefined;
    try {
      localStorage.setItem(PREFS, JSON.stringify({ ...loadPrefs(), printer: ALS_PDF, annots: annots.checked, gray: gray.checked, pdfArt: pixel() ? "pixel" : "vektor", stufe: stufe(), maxMb: mb }));
    } catch {
      /* egal */
    }
    const ziel = await pickSavePath(`${(session.name || "Dokument").replace(/\.pdf$/i, "")}${pixel() ? " (Bild)" : ""}.pdf`);
    if (!ziel) return;
    const prog = progress("Als PDF speichern", false);
    try {
      prog.set(0, seiten.length + 1, "Druckdaten werden erstellt …");
      const bytes = await druckBytes();
      let pdf: Uint8Array, dpi = 0;
      if (pixel()) ({ pdf, dpi } = await pixelPdf(bytes, seiten, { stufe: stufe(), maxMb: mb, grau: gray.checked, fortschritt: (n, von) => prog.set(n + 1, von + 1, `Seite ${n + 1} von ${von} wird gezeichnet …`) }));
      else pdf = await vektorPdf(bytes, seiten);
      await writeFile(ziel, pdf);
      prog.close();
      const groesse = `${(pdf.length / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;
      toast(`Gespeichert: ${baseName(ziel)} (${groesse}${pixel() ? `, ${dpi} dpi` : ""})${mb && pdf.length > mb * 1024 * 1024 ? ` – kleiner ging es bei ${seiten.length} Seite(n) nicht` : ""}`, "ok", 5000);
    } catch (e) {
      prog.close();
      toast("Speichern fehlgeschlagen: " + (e instanceof ExportError ? e.message : String(e)), "error");
    }
  }

  const prog = progress("Drucken", false);
  prog.set(0, 2, "Druckdaten werden erstellt …");
  try {
    const bytes = await druckBytes();
    prog.set(1, 2, `${list.length} Seite(n) werden an „${job.printer}“ gesendet …`);
    await invoke("print_run", bytes, { headers: { job: encodeURIComponent(JSON.stringify(job)) } });
    prog.close();
    toast(`${list.length} Seite(n) an „${job.printer}“ gesendet`);
  } catch (e) {
    prog.close();
    toast("Drucken fehlgeschlagen: " + (e instanceof ExportError ? e.message : String(e)), "error");
  }
}

/** Nur für den Druck: Seite auf den sichtbaren Ausschnitt beschneiden (CropBox im Seitenraum, Drehung bleibt) */
async function cropPage(bytes: Uint8Array, index: number, r: Rect): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  doc.getPage(index).setCropBox(r.x, r.y, r.w, r.h);
  return doc.save({ useObjectStreams: false });
}
