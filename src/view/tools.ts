// Werkzeuge: Auswählen, Zeichnen, Text, Stempel, Messen … – ein gemeinsamer Ablauf für alle

import type { Session } from "../core/session";
import type { Annot, FontFamily, Pt, Rect } from "../core/types";
import { ocrSchrift } from "../features/ocrtext";
import { annotBounds, dist, hasRect, hitTest, isLocked, moveAnnot, normRect, scaleFromCalibration, uid } from "../core/geometry";
import type { PageView, Viewer } from "./viewer";
import { FONT_CSS } from "./annotRender";
import { runFamily } from "./textLayer";
import { confirmBox, promptBox, toast } from "../ui/dialog";
import type { TextRun } from "../core/engine";
import { settings } from "../core/settings";

export type ToolId =
  | "select" | "hand" | "textedit" | "text" | "note" | "highlight" | "ink" | "line" | "arrow"
  | "rect" | "ellipse" | "cloud" | "check" | "cross" | "marker" | "stamp" | "signature" | "image" | "measure" | "area" | "calibrate" | "ocrarea" | "radierer";

export const TOOL_HINTS: Record<ToolId, string> = {
  select: "Klicken: Anmerkung wählen · Ziehen: verschieben · Rahmen auf freier Fläche oder Strg+Klick: mehrere wählen · Entf: löschen · Doppelklick: Text bearbeiten",
  hand: "Ziehen: Ansicht verschieben (auch mit Leertaste oder mittlerer Maustaste)",
  textedit: "Auf vorhandenen Text klicken und ändern · Enter: neue Zeile · Strg+Enter oder Klick daneben übernimmt · Esc bricht ab",
  text: "Klicken und schreiben · Strg+Enter oder Klick daneben übernimmt",
  note: "Klicken: Kommentar setzen",
  highlight: "Rechteck über den Text ziehen",
  ink: "Freihand zeichnen",
  radierer: "Über Anmerkungen ziehen oder klicken: sie werden gelöscht (Rückgängig mit Strg+Z) · Esc beendet",
  line: "Linie ziehen (Umschalt: waagerecht/senkrecht)",
  arrow: "Pfeil ziehen (Umschalt: waagerecht/senkrecht)",
  rect: "Rechteck ziehen",
  ellipse: "Ellipse ziehen",
  marker: "Mit dem Marker darüberstreichen",
  cloud: "Rahmen ziehen: Änderungswolke",
  check: "Klicken: Haken setzen (Ziehen: Größe wählen)",
  cross: "Klicken: Kreuz setzen (Ziehen: Größe wählen)",
  stamp: "Klicken oder Rahmen ziehen: Stempel setzen",
  signature: "Klicken oder Rahmen ziehen: Unterschrift setzen",
  image: "Klicken oder Rahmen ziehen: Bild setzen",
  measure: "Anfang anklicken, Ende anklicken (Umschalt: waagerecht/senkrecht) · Esc bricht ab",
  area: "Eckpunkte klicken · Doppelklick oder Enter schließt · Rücktaste: Punkt zurück · Esc: abbrechen",
  calibrate: "Anfang und Ende einer bekannten Strecke anklicken, dann echte Länge eingeben",
  ocrarea: "Rahmen um den Text ziehen: nur dieser Bereich wird erkannt und kopiert · Esc bricht ab",
};

/** Werkzeuge zum Bearbeiten (öffnen das Register „Bearbeiten“) */
export const COMMENT_TOOLS: ToolId[] = ["textedit", "text", "note", "highlight", "ink", "marker", "line", "arrow", "rect", "ellipse", "cloud", "check", "cross", "stamp", "signature", "image", "radierer"];

export interface Props {
  color: string;
  width: number;
  fontSize: number;
  font: FontFamily;
  fill: string | null;
  highlight: string;
  /** Prüfzeichen haben ihre eigene, gemerkte Farbe (Haken grün, Kreuz rot) */
  check: string;
  cross: string;
  stamp: { text: string; sub: string; color: string };
}

/** Welche gemerkte Farbe zu einer Werkzeug- bzw. Anmerkungsart gehört */
export type ColorKey = "color" | "highlight" | "check" | "cross";
export const colorKeyOf = (type: string): ColorKey => (type === "highlight" || type === "check" || type === "cross" ? type : "color");

type Drag =
  | { kind: "pan"; x: number; y: number; sl: number; st: number }
  | { kind: "move"; pv: PageView; start: Pt; orig: Annot; moved: boolean }
  | { kind: "resize"; pv: PageView; fixed: Pt; orig: Annot & { rect: Rect } }
  | { kind: "draw"; pv: PageView; start: Pt; tool: ToolId; points: Pt[] }
  // Auswahlrahmen auf freier Fläche (Wunsch 04.12.2026): alle Anmerkungen darin wählen – Entf löscht sie gemeinsam
  | { kind: "rahmen"; pv: PageView; start: Pt; end: Pt }
  // Radiergummi: was der Zeiger berührt, verschwindet – gelöscht wird beim Loslassen in einem Schritt
  | { kind: "radier"; pv: PageView }
  // mehrere gewählte gemeinsam verschieben (nach dem Auswahlrahmen) – gezeichnet über „versatz“, gespeichert beim Loslassen in einem Schritt
  | { kind: "mehrMove"; pv: PageView; start: Pt; moved: boolean };

const PROPS_KEY = "pdfeditor.props";

export class Tools {
  tool: ToolId = "select";
  props: Props = {
    color: "#e03131",
    width: 1.5,
    fontSize: 12,
    font: "sans",
    fill: null,
    highlight: "#ffe066",
    check: "#2b8a3e",
    cross: "#e03131",
    stamp: { text: "GEPRÜFT", sub: "", color: "#2b8a3e" },
  };
  selection: { pageId: string; id: string } | null = null;
  /** mehrere gewählte Anmerkungen einer Seite (Auswahlrahmen, Strg+Klick) */
  mehr: { pageId: string; ids: string[] } | null = null;
  /** Auswahlrahmen beim Ziehen (PDF-Raum) und was der Radiergummi gerade berührt hat */
  rahmen: { pageId: string; rect: Rect } | null = null;
  radiert: { pageId: string; ids: Set<string> } | null = null;
  versatz: { pageId: string; ids: Set<string>; dx: number; dy: number } | null = null;
  draft: { pageId: string; annot: Annot } | null = null;
  /** Bild für Unterschrift/Bild-Werkzeug */
  pending: { dataUrl: string; w: number; h: number } | null = null;
  private drag: Drag | null = null;
  private areaPts: { pageId: string; pts: Pt[] } | null = null;
  /** Messen/Kalibrieren: Anfang ist geklickt, der nächste Klick setzt das Ende */
  private twoClick: { pv: PageView; start: Pt } | null = null;
  private spaceDown = false;
  /** Ansicht „Erkannter Text“ (Plan blass, erkannte Wörter darüber, ein Klick berichtigt) */
  ocrSicht = false;
  /** Texterkennung: aufgezogener Bereich bzw. angeklicktes erkanntes Wort */
  onOcrArea?: (pv: PageView, rect: Rect) => void;
  onOcrWord?: (pv: PageView, index: number) => void;
  private editor: HTMLTextAreaElement | null = null;

  constructor(private session: Session, private viewer: Viewer, private changed: () => void) {
    try {
      Object.assign(this.props, JSON.parse(localStorage.getItem(PROPS_KEY) ?? "{}"));
    } catch {
      /* Standardwerte */
    }
    const c = viewer.content;
    c.addEventListener("pointerdown", (e) => this.down(e));
    c.addEventListener("pointermove", (e) => this.move(e));
    c.addEventListener("pointerup", (e) => this.up(e));
    c.addEventListener("dblclick", (e) => this.dbl(e));
    window.addEventListener("keydown", (e) => {
      if (e.code === "Space" && !isTyping(e)) {
        this.spaceDown = true;
        viewer.scroller.classList.add("panning");
      }
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") {
        this.spaceDown = false;
        viewer.scroller.classList.toggle("panning", this.tool === "hand");
      }
    });
  }

  saveProps() {
    try {
      localStorage.setItem(PROPS_KEY, JSON.stringify(this.props));
    } catch {
      /* egal */
    }
  }

  setTool(t: ToolId) {
    this.commitEditor();
    this.tool = t;
    this.areaPts = null;
    this.twoClick = null;
    this.draft = null;
    if (t !== "select") {
      this.selection = null;
      this.mehr = null;
    }
    this.viewer.scroller.dataset.tool = t;
    this.viewer.scroller.classList.toggle("panning", t === "hand");
    this.viewer.refreshText();
    this.viewer.redrawAnnots();
    this.changed();
  }

  wantsText() {
    return this.tool === "select" || this.tool === "textedit";
  }

  // ---- Auswahl ----
  selected(): Annot | null {
    if (!this.selection) return null;
    return this.session.annotsOf(this.selection.pageId).find((a) => a.id === this.selection!.id) ?? null;
  }

  select(pageId: string | null, id?: string) {
    const prev = this.selection?.pageId ?? this.mehr?.pageId;
    this.selection = pageId && id ? { pageId, id } : null;
    this.mehr = null;
    if (prev) this.viewer.redrawAnnots(prev);
    if (pageId) this.viewer.redrawAnnots(pageId);
    this.changed();
  }

  deleteSelected() {
    if (this.mehr) {
      const { pageId, ids } = this.mehr;
      this.mehr = null;
      this.session.setAnnots(pageId, this.session.annotsOf(pageId).filter((a) => !ids.includes(a.id)));   // ein Schritt für Rückgängig
      this.changed();
      return;
    }
    if (!this.selection) return;
    this.session.removeAnnot(this.selection.pageId, this.selection.id);
    this.selection = null;
  }

  /** Radiergummi: was am Punkt liegt, verschwindet (gelöscht wird beim Loslassen) */
  private radieren(pv: PageView, p: Pt) {
    if (!this.radiert) return;
    const tol = 6 / this.viewer.scale;
    let neu = false;
    for (const a of this.waehlbar(pv.ref.id)) if (!this.radiert.ids.has(a.id) && hitTest(a, p, tol)) { this.radiert.ids.add(a.id); neu = true; }
    if (neu) this.viewer.redrawAnnots(pv.ref.id);
  }

  /** von außen (Einfügen, Duplizieren): diese Anmerkungen wählen */
  waehleAlle(pageId: string, ids: string[]) {
    this.waehleMehr(pageId, ids);
  }

  /** mehrere wählen – eine allein wird die gewöhnliche Auswahl (mit Griffen) */
  private waehleMehr(pageId: string, ids: string[]) {
    if (ids.length === 1) return this.select(pageId, ids[0]);
    const prev = this.selection?.pageId ?? this.mehr?.pageId;
    this.selection = null;
    this.mehr = ids.length ? { pageId, ids } : null;
    if (prev && prev !== pageId) this.viewer.redrawAnnots(prev);
    this.viewer.redrawAnnots(pageId);
    this.changed();
  }

  /** Anmerkungen, die man wählen oder löschen darf (keine fremden aus dem Bauportal, keine Texterkennung) */
  private waehlbar(pageId: string) {
    return this.session.annotsOf(pageId).filter((a) => !isLocked(a) && a.type !== "ocr");
  }

  /** Farbe/Stärke/Schrift auf die gewählte Anmerkung übertragen */
  applyProps(which: "color" | "width" | "font" | "fill") {
    this.saveProps();
    if (which === "color" && this.editor) this.editorColor?.(this.props[colorKeyOf(this.tool)]);
    const a = this.selected();
    if (!a || !this.selection) return;
    const p = this.props;
    let n: Annot = a;
    if (which === "color" && "color" in a) n = { ...a, color: p[colorKeyOf(a.type)] } as Annot;
    if (which === "width" && "width" in a) n = { ...a, width: p.width } as Annot;
    if (which === "font" && (a.type === "text" || a.type === "textedit")) n = { ...a, size: p.fontSize, font: p.font };
    if (which === "fill" && (a.type === "rect" || a.type === "ellipse")) n = { ...a, fill: p.fill ?? undefined };
    if (n !== a) this.session.replaceAnnot(this.selection.pageId, n);
  }

  // ---- Zeiger ----
  private down(e: PointerEvent) {
    if (this.editor && e.target !== this.editor) this.commitEditor();
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
    const pan = this.tool === "hand" || this.spaceDown || e.button === 1;
    if (pan) {
      e.preventDefault();
      const s = this.viewer.scroller;
      this.drag = { kind: "pan", x: e.clientX, y: e.clientY, sl: s.scrollLeft, st: s.scrollTop };
      this.viewer.content.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    const loc = this.viewer.locate({ x: e.clientX, y: e.clientY });
    if (!loc) return;
    const { pv, pdf } = loc;
    const tol = 5 / this.viewer.scale;

    switch (this.tool) {
      case "select": {
        if (this.ocrSicht && this.onOcrWord) {
          const words = this.session.annotsOf(pv.ref.id).flatMap((a) => (a.type === "ocr" ? a.words : []));
          const i = words.findIndex((w) => pdf.x >= w.rect.x && pdf.x <= w.rect.x + w.rect.w && pdf.y >= w.rect.y && pdf.y <= w.rect.y + w.rect.h);
          if (i >= 0) {
            e.preventDefault();
            this.onOcrWord(pv, i);
            return;
          }
        }
        const sel = this.selected();
        if (sel && this.selection?.pageId === pv.ref.id && hasRect(sel) && this.onHandle(pv, sel, loc.view)) {
          e.preventDefault();
          const b = pv.vp.rectToView(sel.rect);
          this.drag = { kind: "resize", pv, fixed: pv.vp.toPdf({ x: b.x, y: b.y }), orig: sel };
          this.viewer.content.setPointerCapture(e.pointerId);
          return;
        }
        const hit = [...this.session.annotsOf(pv.ref.id)].reverse().find((a) => !isLocked(a) && hitTest(a, pdf, tol));
        if (hit && (e.ctrlKey || e.metaKey)) {   // Strg+Klick: dazu bzw. wieder heraus
          e.preventDefault();
          const vorher = this.mehr?.pageId === pv.ref.id ? this.mehr.ids : this.selection?.pageId === pv.ref.id ? [this.selection.id] : [];
          this.waehleMehr(pv.ref.id, vorher.includes(hit.id) ? vorher.filter((x) => x !== hit.id) : [...vorher, hit.id]);
          return;
        }
        if (hit && this.mehr?.pageId === pv.ref.id && this.mehr.ids.includes(hit.id)) {   // eine der gewählten: alle gemeinsam verschieben
          e.preventDefault();
          this.drag = { kind: "mehrMove", pv, start: pdf, moved: false };
          this.viewer.content.setPointerCapture(e.pointerId);
          return;
        }
        if (!hit && !(e.target as HTMLElement).closest?.(".textLayer span")) {   // freie Fläche (kein Text darunter): Auswahlrahmen
          e.preventDefault();
          if (this.selection || this.mehr) this.select(null);
          this.drag = { kind: "rahmen", pv, start: pdf, end: pdf };
          this.viewer.content.setPointerCapture(e.pointerId);
          return;
        }
        if (hit) {
          e.preventDefault();
          this.select(pv.ref.id, hit.id);
          this.drag = { kind: "move", pv, start: pdf, orig: hit, moved: false };
          this.viewer.content.setPointerCapture(e.pointerId);
        } else if (this.selection) {
          this.select(null);
        }
        return; // sonst normale Textauswahl
      }
      case "radierer": {
        e.preventDefault();
        this.radiert = { pageId: pv.ref.id, ids: new Set() };
        this.drag = { kind: "radier", pv };
        this.radieren(pv, pdf);
        this.viewer.content.setPointerCapture(e.pointerId);
        return;
      }
      case "textedit": {
        e.preventDefault();
        const existing = [...this.session.annotsOf(pv.ref.id)].reverse().find((a) => a.type === "textedit" && hitTest(a, pdf, tol));
        if (existing && existing.type === "textedit") {
          this.openTextEditEditor(pv, existing);
          return;
        }
        void this.textEditAt(pv, pdf);
        return;
      }
      case "text":
        e.preventDefault();
        this.openTextEditor(pv, pdf);
        return;
      case "note":
        e.preventDefault();
        void this.placeNote(pv, pdf);
        return;
      case "area": {
        e.preventDefault();
        if (!this.areaPts || this.areaPts.pageId !== pv.ref.id) this.areaPts = { pageId: pv.ref.id, pts: [] };
        const pts = this.areaPts.pts;
        // Klick auf ersten Punkt schließt
        if (pts.length >= 3 && dist(pts[0], pdf) < 8 / this.viewer.scale) {
          this.finishArea();
          return;
        }
        pts.push(pdf);
        this.setDraft(pv.ref.id, { id: "draft", type: "area", points: [...pts], color: this.props.color });
        return;
      }
      case "measure":
      case "calibrate": {
        // Klick – Klick: erster Klick Anfang, zweiter Klick Ende
        e.preventDefault();
        const t = this.twoClick;
        if (!t || t.pv.ref.id !== pv.ref.id) {
          this.twoClick = { pv, start: pdf };
          return;
        }
        this.twoClick = null;
        const end = e.shiftKey ? snap(t.start, pdf) : pdf;
        this.clearDraft();
        if (dist(t.start, end) * this.viewer.scale < 4) return;
        if (this.tool === "calibrate") void this.calibrate(pv, t.start, end);
        else {
          const a = this.build("measure", pv, t.start, end, []);
          if (a) this.commitNew(pv.ref.id, { ...a, id: uid("a") });
        }
        return;
      }
      default:
        e.preventDefault();
        this.drag = { kind: "draw", pv, start: pdf, tool: this.tool, points: [pdf] };
        this.viewer.content.setPointerCapture(e.pointerId);
    }
  }

  private move(e: PointerEvent) {
    const d = this.drag;
    if (!d) {
      if (this.twoClick) {
        const { pv, start } = this.twoClick;
        const r = pv.el.getBoundingClientRect();
        let p = pv.vp.toPdf({ x: e.clientX - r.left, y: e.clientY - r.top });
        if (e.shiftKey) p = snap(start, p);
        const a = this.build(this.tool, pv, start, p, []);
        if (a) this.setDraft(pv.ref.id, a);
        return;
      }
      if (this.tool === "area" && this.areaPts) {
        const pv = this.viewer.pageView(this.areaPts.pageId);
        if (!pv) return;
        const r = pv.el.getBoundingClientRect();
        const p = pv.vp.toPdf({ x: e.clientX - r.left, y: e.clientY - r.top });
        this.setDraft(pv.ref.id, { id: "draft", type: "area", points: [...this.areaPts.pts, p], color: this.props.color });
      }
      return;
    }
    if (d.kind === "pan") {
      this.viewer.scroller.scrollLeft = d.sl - (e.clientX - d.x);
      this.viewer.scroller.scrollTop = d.st - (e.clientY - d.y);
      return;
    }
    const r = d.pv.el.getBoundingClientRect();
    let p = d.pv.vp.toPdf({ x: e.clientX - r.left, y: e.clientY - r.top });
    if (d.kind === "rahmen") {
      d.end = p;
      this.rahmen = { pageId: d.pv.ref.id, rect: normRect(d.start, p) };
      this.viewer.redrawAnnots(d.pv.ref.id);
      return;
    }
    if (d.kind === "radier") {
      this.radieren(d.pv, p);
      return;
    }
    if (d.kind === "mehrMove") {
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      if (!d.moved && Math.hypot(dx, dy) * this.viewer.scale < 3) return;
      d.moved = true;
      this.versatz = { pageId: d.pv.ref.id, ids: new Set(this.mehr?.ids ?? []), dx, dy };
      this.viewer.redrawAnnots(d.pv.ref.id);
      return;
    }
    if (d.kind === "move") {
      const dx = p.x - d.start.x;
      const dy = p.y - d.start.y;
      if (!d.moved && Math.hypot(dx, dy) * this.viewer.scale < 3) return;
      d.moved = true;
      this.setDraft(d.pv.ref.id, { ...moveAnnot(d.orig, dx, dy), id: "draft" }, d.orig.id);
      return;
    }
    if (d.kind === "resize") {
      this.setDraft(d.pv.ref.id, { ...d.orig, id: "draft", rect: normRect(d.fixed, p) } as Annot, d.orig.id);
      return;
    }
    // Zeichnen
    if (e.shiftKey && ["line", "arrow"].includes(d.tool)) p = snap(d.start, p);
    if (d.tool === "ink" || d.tool === "marker") {
      const last = d.points[d.points.length - 1];
      if (dist(last, p) * this.viewer.scale >= 1.5) d.points.push(p);
    } else {
      d.points = [d.start, p];
    }
    const a = this.build(d.tool, d.pv, d.start, p, d.points);
    if (a) this.setDraft(d.pv.ref.id, a);
  }

  private up(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    try {
      this.viewer.content.releasePointerCapture(e.pointerId);
    } catch {
      /* schon frei */
    }
    if (d.kind === "pan") return;
    if (d.kind === "rahmen") {
      this.rahmen = null;
      const R = normRect(d.start, d.end);
      if (dist(d.start, d.end) * this.viewer.scale < 4) return void this.viewer.redrawAnnots(d.pv.ref.id);
      const ids = this.waehlbar(d.pv.ref.id).filter((a) => { const b = annotBounds(a); return b && b.x < R.x + R.w && b.x + b.w > R.x && b.y < R.y + R.h && b.y + b.h > R.y; }).map((a) => a.id);
      this.waehleMehr(d.pv.ref.id, ids);
      return;
    }
    if (d.kind === "mehrMove") {
      const v = this.versatz;
      this.versatz = null;
      if (d.moved && v) this.session.setAnnots(d.pv.ref.id, this.session.annotsOf(d.pv.ref.id).map((a) => (v.ids.has(a.id) ? moveAnnot(a, v.dx, v.dy) : a)));   // ein Schritt
      else this.viewer.redrawAnnots(d.pv.ref.id);
      return;
    }
    if (d.kind === "radier") {
      const ids = this.radiert?.ids ?? new Set<string>();
      this.radiert = null;
      if (ids.size) this.session.setAnnots(d.pv.ref.id, this.session.annotsOf(d.pv.ref.id).filter((a) => !ids.has(a.id)));   // ein Schritt
      else this.viewer.redrawAnnots(d.pv.ref.id);
      return;
    }
    const draft = this.draft?.annot;
    this.draft = null;
    if (d.kind === "move") {
      if (d.moved && draft) this.session.replaceAnnot(d.pv.ref.id, { ...draft, id: d.orig.id });
      else this.viewer.redrawAnnots(d.pv.ref.id);
      return;
    }
    if (d.kind === "resize") {
      if (draft && hasRect(draft) && draft.rect.w > 2 && draft.rect.h > 2) this.session.replaceAnnot(d.pv.ref.id, { ...draft, id: d.orig.id });
      else this.viewer.redrawAnnots(d.pv.ref.id);
      return;
    }
    const r = d.pv.el.getBoundingClientRect();
    const end = d.pv.vp.toPdf({ x: e.clientX - r.left, y: e.clientY - r.top });
    const dragged = dist(d.start, end) * this.viewer.scale > 4;
    // Platzieren per Klick (Stempel, Bilder)
    if (["stamp", "signature", "image", "check", "cross"].includes(d.tool)) {
      const a = dragged && draft ? draft : this.build(d.tool, d.pv, d.start, end, [], true);
      if (a) this.commitNew(d.pv.ref.id, { ...a, id: uid("a") });
      return;
    }
    if (d.tool === "ocrarea") {
      this.viewer.redrawAnnots(d.pv.ref.id);
      this.setTool("select");
      if (dragged) this.onOcrArea?.(d.pv, normRect(d.start, end));
      return;
    }
    if (!dragged && d.tool !== "ink" && d.tool !== "marker") {
      this.viewer.redrawAnnots(d.pv.ref.id);
      return;
    }
    if (draft) this.commitNew(d.pv.ref.id, { ...draft, id: uid("a") });
  }

  private dbl(e: MouseEvent) {
    if (this.tool === "area" && this.areaPts) {
      // Doppelklick fügt beim ersten Klick schon einen Punkt hinzu: doppelten entfernen
      const pts = this.areaPts.pts;
      if (pts.length > 3 && dist(pts[pts.length - 1], pts[pts.length - 2]) * this.viewer.scale < 4) pts.pop();
      this.finishArea();
      return;
    }
    if (this.tool !== "select") return;
    const loc = this.viewer.locate({ x: e.clientX, y: e.clientY });
    if (!loc) return;
    const a = this.selected();
    if (!a || this.selection?.pageId !== loc.pv.ref.id) return;
    this.editAnnot(loc.pv, a);
  }

  /** oberste Anmerkung unter einem Punkt */
  annotAt(pv: PageView, p: Pt): Annot | null {
    const tol = 5 / this.viewer.scale;
    return [...this.session.annotsOf(pv.ref.id)].reverse().find((a) => !isLocked(a) && hitTest(a, p, tol)) ?? null;
  }

  /** Inhalt bearbeiten (Doppelklick oder Kontextmenü); false = Art hat keinen Inhalt */
  editAnnot(pv: PageView, a: Annot): boolean {
    if (a.type === "text") this.openTextEditor(pv, a.pos, a);
    else if (a.type === "textedit") this.openTextEditEditor(pv, a);
    else if (a.type === "note") void this.editNote(pv.ref.id, a);
    else if (a.type === "stamp") void this.editStamp(pv.ref.id, a);
    else return false;
    return true;
  }

  /** Textfeld an einer Stelle beginnen (Kontextmenü) */
  textAt(pv: PageView, p: Pt) {
    this.openTextEditor(pv, p);
  }

  noteAt(pv: PageView, p: Pt) {
    void this.placeNote(pv, p);
  }

  stampAt(pv: PageView, p: Pt) {
    const a = this.build("stamp", pv, p, p, [], true);
    if (a) this.commitNew(pv.ref.id, { ...a, id: uid("a") });
  }

  /** Markieren/Unterstreichen/Durchstreichen aus einer Textauswahl */
  markText(pageId: string, type: "highlight" | "underline" | "strike", quads: Rect[]) {
    if (!quads.length) return;
    const x0 = Math.min(...quads.map((q) => q.x));
    const y0 = Math.min(...quads.map((q) => q.y));
    const x1 = Math.max(...quads.map((q) => q.x + q.w));
    const y1 = Math.max(...quads.map((q) => q.y + q.h));
    const color = type === "highlight" ? this.props.highlight : type === "underline" ? "#1971c2" : "#c92a2a";
    this.commitNew(pageId, { id: uid("a"), type, rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, quads: quads.length > 1 ? quads : undefined, color });
  }

  /** Tastatur aus main.ts */
  key(e: KeyboardEvent): boolean {
    if (this.twoClick && e.key === "Escape") {
      this.twoClick = null;
      this.clearDraft();
      return true;
    }
    if (this.tool === "area" && this.areaPts) {
      if (e.key === "Enter") return this.finishArea(), true;
      if (e.key === "Escape") {
        this.areaPts = null;
        this.clearDraft();
        return true;
      }
      if (e.key === "Backspace") {
        this.areaPts.pts.pop();
        this.setDraft(this.areaPts.pageId, { id: "draft", type: "area", points: [...this.areaPts.pts], color: this.props.color });
        return true;
      }
    }
    if ((e.key === "Delete" || e.key === "Backspace") && (this.selection || this.mehr)) {
      this.deleteSelected();
      return true;
    }
    if (e.key === "Escape") {
      if (this.selection || this.mehr) this.select(null);
      else if (this.tool !== "select") this.setTool("select");
      return true;
    }
    if (this.selection && e.key.startsWith("Arrow")) {
      const a = this.selected();
      if (!a) return false;
      const pv = this.viewer.pageView(this.selection.pageId)!;
      const step = (e.shiftKey ? 10 : 1) / this.viewer.scale;
      const v = { x: e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, y: e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0 };
      const p0 = pv.vp.toPdf({ x: 0, y: 0 });
      const p1 = pv.vp.toPdf(v);
      this.session.replaceAnnot(this.selection.pageId, moveAnnot(a, p1.x - p0.x, p1.y - p0.y));
      return true;
    }
    return false;
  }

  // ---- Hilfen ----
  private onHandle(pv: PageView, a: Annot, view: Pt) {
    const b = annotBounds(a);
    if (!b) return false;
    const r = pv.vp.rectToView(b);
    return Math.abs(view.x - (r.x + r.w + 2)) < 8 && Math.abs(view.y - (r.y + r.h + 2)) < 8;
  }

  private setDraft(pageId: string, a: Annot, hideId?: string) {
    this.draft = { pageId, annot: a };
    this.hiddenId = hideId ?? null;
    this.viewer.redrawAnnots(pageId);
  }
  hiddenId: string | null = null;

  private clearDraft() {
    const p = this.draft?.pageId ?? this.areaPts?.pageId;
    this.draft = null;
    this.hiddenId = null;
    if (p) this.viewer.redrawAnnots(p);
    else this.viewer.redrawAnnots();
  }

  private commitNew(pageId: string, a: Annot) {
    this.draft = null;
    this.hiddenId = null;
    const name = settings().name;
    a = { ...a, created: new Date().toISOString(), ...(name ? { author: name } : {}) };
    this.session.addAnnot(pageId, a);
    if (["stamp", "signature", "image", "text", "note"].includes(this.tool)) {
      this.tool = "select";
      this.viewer.scroller.dataset.tool = "select";
      this.viewer.refreshText();
      this.select(pageId, a.id);
    }
  }

  /** Rechteck aus Bildschirmgröße um einen Mittelpunkt (für Stempel/Bilder per Klick) */
  private screenRect(pv: PageView, center: Pt, wPt: number, hPt: number): Rect {
    const turned = pv.vp.rotation % 180 !== 0;
    const w = turned ? hPt : wPt;
    const h = turned ? wPt : hPt;
    return { x: center.x - w / 2, y: center.y - h / 2, w, h };
  }

  private build(tool: ToolId, pv: PageView, a: Pt, b: Pt, points: Pt[], click = false): Annot | null {
    const p = this.props;
    const id = "draft";
    const angle = pv.vp.screenRightAngle;
    switch (tool) {
      case "ink":
        return { id, type: "ink", points: [...points], color: p.color, width: p.width };
      case "marker":
        return { id, type: "ink", points: [...points], color: p.color, width: Math.max(6, p.width * 5), marker: true };
      case "cloud":
        return { id, type: "cloud", rect: normRect(a, b), color: p.color, width: p.width };
      case "check":
      case "cross": {
        // per Klick in fester Bildschirmgröße, per Ziehen so groß wie gezogen
        const rect = click ? this.screenRect(pv, a, tool === "check" ? 23 : 20, tool === "check" ? 18 : 20) : normRect(a, b);
        return { id, type: tool, rect, color: p[tool], width: p.width, angle };
      }
      case "line":
      case "arrow":
        // Spitze dort, wo man zu ziehen beginnt (Spitze liegt im Datenmodell bei b)
        return tool === "arrow" ? { id, type: tool, a: b, b: a, color: p.color, width: p.width } : { id, type: tool, a, b, color: p.color, width: p.width };
      case "rect":
      case "ellipse":
        return { id, type: tool, rect: normRect(a, b), color: p.color, width: p.width, fill: p.fill ?? undefined };
      case "highlight":
        return { id, type: "highlight", rect: normRect(a, b), color: p.highlight };
      case "ocrarea":
        return { id, type: "rect", rect: normRect(a, b), color: "#7048e8", width: 1.5 };
      case "measure":
      case "calibrate":
        return { id, type: "measure", a, b, color: tool === "calibrate" ? "#1971c2" : p.color };
      case "stamp": {
        const rect = click ? this.screenRect(pv, a, 150, 46) : normRect(a, b);
        const sub = p.stamp.sub || (settings().stampDate ? new Date().toLocaleDateString("de-DE") : "");
        return { id, type: "stamp", rect, text: p.stamp.text, sub, color: p.stamp.color, angle };
      }
      case "signature":
      case "image": {
        if (!this.pending) return null;
        const ratio = this.pending.h / this.pending.w;
        let rect: Rect;
        if (click) {
          const w = tool === "signature" ? 160 : Math.min(250, this.pending.w * 0.75);
          rect = this.screenRect(pv, a, w, w * ratio);
        } else {
          rect = normRect(a, b);
        }
        return { id, type: "image", rect, dataUrl: this.pending.dataUrl, angle };
      }
      default:
        return null;
    }
  }

  private finishArea() {
    const ap = this.areaPts;
    this.areaPts = null;
    if (!ap || ap.pts.length < 3) {
      this.clearDraft();
      return;
    }
    this.commitNew(ap.pageId, { id: uid("a"), type: "area", points: ap.pts, color: this.props.color });
  }

  private async calibrate(pv: PageView, a: Pt, b: Pt) {
    const val = await promptBox("Maßstab kalibrieren", "Wie lang ist diese Strecke in Wirklichkeit (in Metern)?", "");
    if (val === null) return;
    const m = Number(val.replace(",", ".").trim());
    if (!(m > 0)) {
      toast("Bitte eine Länge größer 0 eingeben, z. B. 5,00", "error");
      return;
    }
    const scale = scaleFromCalibration(dist(a, b), m);
    const all = this.session.state.pages.length > 1 && (await confirmBox("Maßstab", `Maßstab ${scale.label} auch für alle anderen Seiten übernehmen?`, "Alle Seiten", "Nur diese Seite"));
    this.session.update((s) => {
      const scales = { ...s.scales };
      for (const ref of all ? s.pages : [pv.ref]) scales[ref.id] = scale;
      return { ...s, scales };
    });
    toast(`Maßstab gesetzt: ${scale.label}`);
    this.setTool("measure");
  }

  private async placeNote(pv: PageView, at: Pt) {
    const text = await promptBox("Kommentar", "Text des Kommentars", "", { multiline: true });
    if (!text) return;
    this.commitNew(pv.ref.id, { id: uid("a"), type: "note", pos: at, text, color: "#fcc419" });
  }

  private async editNote(pageId: string, a: Extract<Annot, { type: "note" }>) {
    const text = await promptBox("Kommentar bearbeiten", "Text des Kommentars", a.text, { multiline: true });
    if (text === null) return;
    if (!text.trim()) this.session.removeAnnot(pageId, a.id);
    else this.session.replaceAnnot(pageId, { ...a, text });
  }

  private async editStamp(pageId: string, a: Extract<Annot, { type: "stamp" }>) {
    const sub = await promptBox("Stempel", "Zusatzzeile (z. B. Datum, Name)", a.sub);
    if (sub === null) return;
    this.session.replaceAnnot(pageId, { ...a, sub });
  }

  /** Textstück der Originalseite unter einem Punkt suchen und bearbeiten */
  private async textEditAt(pv: PageView, p: Pt) {
    const runs = await this.session.originalText(pv.ref);
    const tol = 2 / this.viewer.scale;
    const run = runs.find((r) => p.x >= r.bbox[0] - tol && p.x <= r.bbox[2] + tol && p.y >= r.bbox[1] - tol && p.y <= r.bbox[3] + tol);
    if (run) this.startTextEdit(pv, run);
    else if (!this.ocrEditAt(pv, p, tol)) toast("Hier ist kein Text. Gescannte Seiten zuerst mit Texterkennung bearbeiten.", "info");
  }

  /** Gescannte Seite: erkannte Zeile unter dem Punkt weiß abdecken und neu schreiben (die Seite selbst ist ein Bild) */
  private ocrEditAt(pv: PageView, p: Pt, tol: number): boolean {
    const words = this.session.annotsOf(pv.ref.id).flatMap((a) => (a.type === "ocr" ? a.words : []));
    const inside = (r: Rect) => p.x >= r.x - tol && p.x <= r.x + r.w + tol && p.y >= r.y - tol && p.y <= r.y + r.h + tol;
    const hit = words.find((w) => inside(w.rect));
    if (!hit) return false;
    // dieselbe Zeile: senkrecht überwiegend überlappend, waagerecht ohne große Lücke zum Nachbarn
    const h = hit.rect.h;
    const sameLine = words
      .filter((w) => Math.min(w.rect.y + w.rect.h, hit.rect.y + h) - Math.max(w.rect.y, hit.rect.y) > 0.5 * Math.min(w.rect.h, h))
      .sort((a, b) => a.rect.x - b.rect.x);
    const i = sameLine.indexOf(hit);
    let lo = i, hi = i;
    while (lo > 0 && sameLine[lo].rect.x - (sameLine[lo - 1].rect.x + sameLine[lo - 1].rect.w) < 1.5 * h) lo--;
    while (hi < sameLine.length - 1 && sameLine[hi + 1].rect.x - (sameLine[hi].rect.x + sameLine[hi].rect.w) < 1.5 * h) hi++;
    const line = sameLine.slice(lo, hi + 1);
    const x0 = Math.min(...line.map((w) => w.rect.x)), y0 = Math.min(...line.map((w) => w.rect.y));
    const x1 = Math.max(...line.map((w) => w.rect.x + w.rect.w)), y1 = Math.max(...line.map((w) => w.rect.y + w.rect.h));
    const pad = (y1 - y0) * 0.12;
    const cover = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
    // Schriftgröße und Grundlinie aus den Buchstaben (04.12.2026: vorher 85 % der Zeilenhöhe – die Kästen der Erkennung reichen nur
    // von der Unterlänge bis zur Oberlänge, die Schrift stand dadurch rund 40 % zu klein im Eingabefeld)
    const { size, grund } = ocrSchrift(line);
    this.openTextEditor(pv, p, undefined, { type: "text", pos: { x: x0, y: grund }, text: line.map((w) => w.text).join(" "), size, color: "#000000", angle: 0, font: "sans", cover });
    return true;
  }

  /** nach dem Ändern melden, welche Schrift verwendet wurde */
  private async reportFont(id: string) {
    await this.session.editsSettled;
    const r = this.session.editFonts.get(id);
    if (!r) return;
    const msg: Record<string, string> = {
      original: `Originalschrift verwendet (${r.font})`,
      system: `Schrift ${r.font} aus Windows verwendet – im PDF waren nicht alle Zeichen enthalten`,
      similar: `Ähnliche Schrift ${r.font} verwendet – die Originalschrift ist auf diesem Rechner nicht vorhanden`,
      standard: `Ersatzschrift ${r.font} verwendet`,
      failed: "Dieser Text lässt sich nicht ändern (z. B. als Grafik gespeichert)",
    };
    toast(msg[r.how] ?? "", r.how === "failed" ? "error" : r.how === "original" ? "ok" : "info", 4000);
  }

  // ---- Text-Eingabefelder direkt auf der Seite ----
  /** Farbe, die während der Eingabe gewählt wird, gleich in den offenen Editor übernehmen */
  private editorColor: ((c: string) => void) | null = null;

  /** Eingabefeld auf der Seite: Enter = neue Zeile, Strg+Enter oder Klick daneben übernimmt, Esc bricht ab.
   *  done bekommt den Text und die zuletzt gewählte Farbe. */
  private openEditor(pv: PageView, view: Pt, opts: { value: string; px: number; family: string; color: string; bold?: boolean; rotate: number; minWidth: number }, done: (v: string | null, color: string) => void) {
    this.commitEditor();
    const t = document.createElement("textarea");
    t.className = "inline-editor";
    t.value = opts.value;
    t.spellcheck = true;
    t.lang = "de";
    Object.assign(t.style, {
      left: `${view.x}px`,
      top: `${view.y}px`,
      fontSize: `${opts.px}px`,
      fontFamily: opts.family,
      fontWeight: opts.bold ? "700" : "400",
      color: opts.color,
      minWidth: `${opts.minWidth}px`,
      transform: `rotate(${opts.rotate}deg)`,
    });
    const fit = () => {
      t.style.height = "auto";
      t.style.height = `${t.scrollHeight + 2}px`;
      t.style.width = "auto";
      t.style.width = `${Math.max(opts.minWidth, t.scrollWidth + 8)}px`;
    };
    let finished = false;
    let color = opts.color;
    this.editorColor = (c) => {
      color = c;
      t.style.color = c;
    };
    const finish = (v: string | null) => {
      if (finished) return;
      finished = true;
      this.editor = null;
      this.editorColor = null;
      t.remove();
      done(v, color);
    };
    t.addEventListener("input", fit);
    t.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") finish(null);
      else if (e.key === "Enter" && e.ctrlKey) {
        e.preventDefault();
        finish(t.value);
      }
    });
    t.addEventListener("blur", () => finish(t.value));
    (t as any)._finish = finish;
    pv.el.append(t);
    this.editor = t;
    fit();
    setTimeout(() => {
      t.focus();
      t.select();
    }, 0);
  }

  commitEditor() {
    const t = this.editor as any;
    if (t?._finish) t._finish(t.value);
  }

  /** Textfeld schreiben. existing: vorhandenes ändern; preset: neues mit Vorgaben (Text, Größe, Lage, Abdeckung) */
  private openTextEditor(pv: PageView, at: Pt, existing?: Extract<Annot, { type: "text" }>, preset?: Omit<Extract<Annot, { type: "text" }>, "id">) {
    const p = this.props;
    const from = existing ?? preset;
    const size = from?.size ?? p.fontSize;
    const font = from?.font ?? p.font;
    const color = from?.color ?? p.color;
    const angle = from?.angle ?? pv.vp.screenRightAngle;
    // Eingabefeld beginnt oben, Anmerkung speichert die Grundlinie
    let base = from ? from.pos : at;
    const rot = pv.vp.viewAngle(angle);
    const rad = (rot * Math.PI) / 180;
    const bv = pv.vp.toView(base);
    const asc = size * this.viewer.scale * 0.92;
    const topLeft = { x: bv.x + Math.sin(rad) * asc, y: bv.y - Math.cos(rad) * asc };
    if (!from) {
      // Klickpunkt = Oberkante: Grundlinie eine Zeile tiefer
      const tl = pv.vp.toView(at);
      base = pv.vp.toPdf({ x: tl.x - Math.sin(rad) * asc, y: tl.y + Math.cos(rad) * asc });
      Object.assign(topLeft, tl);
    }
    if (from) this.setDraft(pv.ref.id, { ...from, id: "draft", text: "" }, existing?.id);
    this.openEditor(pv, topLeft, { value: from?.text ?? "", px: size * this.viewer.scale, family: FONT_CSS[font], color, rotate: rot, minWidth: 60 }, (v, c) => {
      this.clearDraft();
      if (v === null) return;
      if (existing) {
        if (!v.trim()) this.session.removeAnnot(pv.ref.id, existing.id);
        else this.session.replaceAnnot(pv.ref.id, { ...existing, text: v, color: c });
      } else if (v.trim() && !(preset && v === preset.text && c === preset.color)) {
        this.commitNew(pv.ref.id, { id: uid("a"), type: "text", pos: base, text: v, size, color: c, angle, font, ...(preset?.cover ? { cover: preset.cover } : {}) });
      }
    });
  }

  private startTextEdit(pv: PageView, run: TextRun) {
    const pad = run.size * 0.15;
    const rect = { x: run.bbox[0] - pad, y: run.bbox[1] - pad, w: run.bbox[2] - run.bbox[0] + 2 * pad, h: run.bbox[3] - run.bbox[1] + 2 * pad };
    const a: Extract<Annot, { type: "textedit" }> = {
      id: uid("a"),
      type: "textedit",
      rect,
      text: run.text,
      original: run.text,
      start: run.start,
      count: run.count,
      size: Math.round(run.size * 10) / 10,
      angle: Math.round(run.angle / 90) * 90 % 360,
      font: run.mono ? "mono" : run.serif ? "serif" : "sans",
      bold: run.bold,
    };
    this.openTextEditEditor(pv, a, true, runFamily(run));
  }

  private openTextEditEditor(pv: PageView, a: Extract<Annot, { type: "textedit" }>, isNew = false, family?: string) {
    // während der Bearbeitung: Original abdecken, Text im Eingabefeld
    this.setDraft(pv.ref.id, { ...a, id: "draft", text: "" }, isNew ? undefined : a.id);
    const r = pv.vp.rectToView(a.rect);
    const rot = pv.vp.viewAngle(a.angle);
    this.openEditor(pv, { x: r.x, y: r.y }, { value: a.text, px: a.size * this.viewer.scale, family: family ?? FONT_CSS[a.font], color: a.color ?? "#000000", bold: a.bold, rotate: rot % 180 === 0 ? rot : 0, minWidth: r.w }, (v, c) => {
      this.clearDraft();
      if (v === null) return;
      // Farbe nur, wenn während der Eingabe eine gewählt wurde (sonst bleibt die des Originals)
      const color = c !== (a.color ?? "#000000") ? c : a.color;
      const next: typeof a = { ...a, text: v, ...(color ? { color } : {}) };
      if (isNew) {
        if (v === a.original && !color) return;
        this.session.addAnnot(pv.ref.id, next);
      } else if (v === a.original && !color) {
        this.session.removeAnnot(pv.ref.id, a.id); // zurück zum Original
        return;
      } else if (v !== a.text || color !== a.color) {
        this.session.replaceAnnot(pv.ref.id, next);
      } else return;
      void this.reportFont(a.id);
    });
  }
}

function snap(a: Pt, b: Pt): Pt {
  return Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
}

export function isTyping(e: Event) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}
