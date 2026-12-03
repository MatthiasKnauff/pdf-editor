// Das geöffnete Dokument: Quelldateien, Zustand mit Rückgängig, Seitengeometrie

import { History } from "./history";
import type { Annot, DocState, PageRef, SourceFile } from "./types";
import { PageViewport, type BBox } from "./viewport";
import { closePdf, editText, openPdf, pageText, renderTile, savePdf, type EnginePage, type TextEditReq, type TextEditResult, type TextRun } from "./engine";
import { uid } from "./geometry";
import { readFormFields, type FormWidget } from "./forms";

export interface Source extends SourceFile {
  doc: number; // Engine-Dokument (Original)
  /** Engine-Dokument mit geänderten Texten (= doc, wenn nichts geändert) */
  editDoc: number;
  editKey: string;
  /** zählt hoch, wenn sich der Seiteninhalt durch Textänderungen ändert */
  version: number;
  pages: EnginePage[];
}

type Listener = (reason: ChangeReason) => void;
export type ChangeReason = "state" | "open" | "saved" | "selection" | "edited";

export class Session {
  sources: Source[] = [];
  path: string | null = null;
  name = "";
  formWidgets: FormWidget[] = [];
  private history = new History<DocState>(emptyState());
  private savedState: DocState = this.history.state;
  private listeners = new Set<Listener>();
  private textCache = new Map<string, Promise<TextRun[]>>();
  private origTextCache = new Map<string, Promise<TextRun[]>>();
  private editChain: Promise<void> = Promise.resolve();
  /** verwendete Schrift je Textänderung */
  editFonts = new Map<string, TextEditResult>();
  /** Quelle, deren Inhalt sich zuletzt geändert hat */
  lastEdited = -1;

  get state() {
    return this.history.state;
  }
  get isOpen() {
    return this.sources.length > 0;
  }
  get dirty() {
    return this.history.state !== this.savedState;
  }
  get canUndo() {
    return this.history.canUndo;
  }
  get canRedo() {
    return this.history.canRedo;
  }

  on(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(reason: ChangeReason) {
    for (const l of this.listeners) l(reason);
  }

  /** neues Dokument laden (ersetzt das bisherige) */
  async load(bytes: Uint8Array, name: string, path: string | null, password?: string) {
    const eng = await openPdf(bytes, password);
    await this.closeAll();
    this.sources = [{ name, bytes, doc: eng.doc, editDoc: eng.doc, editKey: "[]", version: 0, pages: eng.pages }];
    this.path = path;
    this.name = name;
    const pages: PageRef[] = eng.pages.map((_, i) => ({ id: uid("p"), src: 0, index: i, rot: 0 }));
    const st: DocState = { pages, annots: {}, scales: {}, form: {} };
    this.history.reset(st);
    this.savedState = st;
    this.formWidgets = await readFormFields(bytes);
    this.emit("open");
  }

  /** weitere Datei als Quelle für einzufügende Seiten öffnen */
  async addSource(bytes: Uint8Array, name: string, password?: string): Promise<number> {
    const eng = await openPdf(bytes, password);
    this.sources.push({ name, bytes, doc: eng.doc, editDoc: eng.doc, editKey: "[]", version: 0, pages: eng.pages });
    return this.sources.length - 1;
  }

  async closeAll() {
    await this.editChain;
    for (const s of this.sources) {
      await closePdf(s.doc);
      if (s.editDoc !== s.doc) await closePdf(s.editDoc);
    }
    this.sources = [];
    this.textCache.clear();
    this.origTextCache.clear();
    this.editFonts.clear();
    this.formWidgets = [];
    this.path = null;
    this.name = "";
    this.history.reset(emptyState());
    this.savedState = this.history.state;
  }

  /** Änderung übernehmen (eine Rückgängig-Stufe) */
  commit(next: DocState) {
    this.history.push(next);
    this.emit("state");
    this.scheduleEdits();
  }

  update(fn: (s: DocState) => DocState) {
    this.commit(fn(this.state));
  }

  undo() {
    if (this.history.undo()) {
      this.emit("state");
      this.scheduleEdits();
    }
  }
  redo() {
    if (this.history.redo()) {
      this.emit("state");
      this.scheduleEdits();
    }
  }

  // ---- Textänderungen (echt im Seiteninhalt, über PDFium) ----

  /** wartet, bis alle Textänderungen in der Engine angekommen sind */
  get editsSettled(): Promise<void> {
    return this.editChain;
  }

  private scheduleEdits() {
    this.editChain = this.editChain.then(() => this.syncEdits()).catch((e) => console.error("Textänderung", e));
  }

  private editsOf(src: number): TextEditReq[] {
    const seen = new Set<string>();
    const out: TextEditReq[] = [];
    for (const ref of this.state.pages) {
      if (ref.src !== src) continue;
      for (const a of this.state.annots[ref.id] ?? []) {
        if (a.type !== "textedit" || a.text === a.original) continue;
        const k = `${ref.index}:${a.start}`;
        if (seen.has(k)) continue; // dieselbe Seite doppelt eingefügt
        seen.add(k);
        out.push({ id: a.id, page: ref.index, start: a.start, count: a.count, original: a.original, text: a.text });
      }
    }
    return out.sort((x, y) => x.page - y.page || x.start - y.start);
  }

  /** Bearbeitete Fassung jeder Quelle passend zum Zustand halten (immer frisch vom Original) */
  private async syncEdits() {
    for (let i = 0; i < this.sources.length; i++) {
      const s = this.sources[i];
      const edits = this.editsOf(i);
      const key = JSON.stringify(edits);
      if (key === s.editKey) continue;
      let next = s.doc;
      if (edits.length) {
        const [doc, results] = await editText(s.doc, edits);
        next = doc;
        for (const r of results) this.editFonts.set(r.id, r);
      }
      const old = s.editDoc;
      s.editDoc = next;
      s.editKey = key;
      s.version++;
      if (old !== s.doc && old !== next) void closePdf(old);
      for (const k of [...this.textCache.keys()]) if (k.startsWith(`${i}:`)) this.textCache.delete(k);
      this.lastEdited = i;
      this.emit("edited");
    }
  }

  /** Quelldateien für Speichern/Drucken: mit Textänderungen aus PDFium */
  async exportSources(): Promise<SourceFile[]> {
    await this.editChain;
    return Promise.all(
      this.sources.map(async (s) => (s.editDoc === s.doc ? { name: s.name, bytes: s.bytes } : { name: s.name, bytes: await savePdf(s.editDoc) })),
    );
  }

  markSaved(path: string, name: string) {
    this.path = path;
    this.name = name;
    this.savedState = this.state;
    this.emit("saved");
  }

  // ---- Anmerkungen ----
  annotsOf(pageId: string): Annot[] {
    return this.state.annots[pageId] ?? [];
  }
  setAnnots(pageId: string, list: Annot[]) {
    this.update((s) => ({ ...s, annots: { ...s.annots, [pageId]: list } }));
  }
  addAnnot(pageId: string, a: Annot) {
    this.setAnnots(pageId, [...this.annotsOf(pageId), a]);
  }
  replaceAnnot(pageId: string, a: Annot) {
    this.setAnnots(pageId, this.annotsOf(pageId).map((x) => (x.id === a.id ? a : x)));
  }
  removeAnnot(pageId: string, id: string) {
    this.setAnnots(pageId, this.annotsOf(pageId).filter((x) => x.id !== id));
  }

  // ---- Seitengeometrie ----
  pageOf(id: string): PageRef | undefined {
    return this.state.pages.find((p) => p.id === id);
  }

  geom(ref: PageRef): { bbox: BBox; rotation: number } {
    if (ref.src === -1) return { bbox: [0, 0, ref.size?.w ?? 595.28, ref.size?.h ?? 841.89], rotation: ref.rot % 360 };
    const p = this.sources[ref.src].pages[ref.index];
    return { bbox: p.bbox, rotation: (p.rotate + ref.rot) % 360 };
  }

  viewport(ref: PageRef, scale: number): PageViewport {
    const g = this.geom(ref);
    return new PageViewport(g.bbox, g.rotation, scale);
  }

  /** Text einer Seite (zwischengespeichert) */
  text(ref: PageRef): Promise<TextRun[]> {
    if (ref.src === -1) return Promise.resolve([]);
    const key = `${ref.src}:${ref.index}`;
    let p = this.textCache.get(key);
    if (!p) {
      const s = this.sources[ref.src];
      p = pageText(s.editDoc, ref.index).catch(() => []);
      this.textCache.set(key, p);
    }
    return p;
  }

  /** Text der unveränderten Originalseite (Grundlage für „Text ändern“) */
  originalText(ref: PageRef): Promise<TextRun[]> {
    if (ref.src === -1) return Promise.resolve([]);
    const key = `${ref.src}:${ref.index}`;
    let p = this.origTextCache.get(key);
    if (!p) {
      p = pageText(this.sources[ref.src].doc, ref.index).catch(() => []);
      this.origTextCache.set(key, p);
    }
    return p;
  }

  /** Teil einer Seite zeichnen (RGBA). x/y/w/h in Gerätepixeln der Gesamtgröße vp */
  async tile(ref: PageRef, vp: PageViewport, x: number, y: number, w: number, h: number, print = false): Promise<ImageData | null> {
    if (ref.src === -1) return null;
    const s = this.sources[ref.src];
    return renderTile(s.editDoc, ref.index, Math.round(vp.width), Math.round(vp.height), ref.rot, x, y, w, h, print);
  }

  /** ganze Seite als Bild (für Miniaturen, Drucken, Vergleich, Texterkennung) */
  async renderPage(ref: PageRef, scale: number, opts: { print?: boolean; maxSide?: number } = {}): Promise<{ canvas: HTMLCanvasElement; vp: PageViewport }> {
    const max = opts.maxSide ?? 8000;
    let vp = this.viewport(ref, scale);
    const longest = Math.max(vp.width, vp.height);
    if (longest > max) vp = this.viewport(ref, (scale * max) / longest);
    const W = Math.max(1, Math.round(vp.width));
    const H = Math.max(1, Math.round(vp.height));
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
    const T = 2048;
    for (let y = 0; y < H; y += T) {
      for (let x = 0; x < W; x += T) {
        const img = await this.tile(ref, vp, x, y, Math.min(T, W - x), Math.min(T, H - y), opts.print);
        if (img) ctx.putImageData(img, x, y);
      }
    }
    return { canvas, vp };
  }
}

export function emptyState(): DocState {
  return { pages: [], annots: {}, scales: {}, form: {} };
}
