// Das geöffnete Dokument: Quelldateien, Zustand mit Rückgängig, Seitengeometrie

import { History } from "./history";
import type { Annot, DocState, PageRef, SourceFile } from "./types";
import { PageViewport, type BBox } from "./viewport";
import { closePdf, editText, openPdf, pageText, renderTile, savePdf, unprotectPdf, type EngineDoc, type EnginePage, type Protection, type TextEditReq, type TextEditResult, type TextRun } from "./engine";
import { uid } from "./geometry";
import { readFormFields, type FormWidget } from "./forms";
import { readAnnots } from "./annotations";
import { applyLayerVisibility, readStructure, type Structure } from "./structure";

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
export type ChangeReason = "state" | "open" | "saved" | "selection" | "edited" | "layers";

export class Session {
  sources: Source[] = [];
  path: string | null = null;
  name = "";
  formWidgets: FormWidget[] = [];
  /** Kennwortschutz, der beim Speichern wieder angewendet wird */
  protection: Protection | null = null;
  /** Dokument verbietet Änderungen (Rechteschutz): nur ansehen/drucken */
  readOnly = false;
  /** Kennwort, mit dem das Dokument geöffnet wurde (für den Druck schreibgeschützter Dokumente) */
  openPassword = "";
  mayPrint = true;
  /** Eigenschaften aus der Datei (Titel, Autor, …) und technische Angaben */
  fileMeta: Record<string, string> = {};
  /** Lesezeichen, Ebenen, Anhänge der Datei */
  structure: Structure = { outline: [], layers: [], attachments: [] };
  /** derzeit ausgeblendete Ebenen (Ansicht/Druck, nicht Teil der Datei) */
  hiddenLayers = new Set<string>();
  private defaultHidden = "";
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
  /** Änderungen außerhalb des Verlaufs (z. B. Kennwortschutz) */
  private extraDirty = false;
  /** Mit dem Bauportal verbunden: diese Anmerkungen werden laufend übertragen und zählen nicht als ungespeichert */
  portal: { transferred(a: Annot): boolean } | null = null;
  private localKeys = new WeakMap<DocState, string>();
  private localKey(s: DocState) {
    let k = this.localKeys.get(s);
    if (k === undefined) {
      const p = this.portal!;
      // leere Listen wie fehlende behandeln (eine Seite ohne Striche hat vorher oft gar keinen Eintrag)
      const annots = Object.fromEntries(Object.entries(s.annots).map(([id, l]) => [id, l.filter((a) => !p.transferred(a))]).filter(([, l]) => l.length));
      k = JSON.stringify({ ...s, annots });
      this.localKeys.set(s, k);
    }
    return k;
  }
  get dirty() {
    if (this.extraDirty) return true;
    if (this.history.state === this.savedState) return false;
    return this.portal ? this.localKey(this.history.state) !== this.localKey(this.savedState) : true;
  }

  /** Änderung von außen (Bauportal) in den aktuellen und alle früheren Stände übernehmen – keine Rückgängig-Stufe, nicht ungespeichert */
  applyRemote(fn: (s: DocState) => DocState) {
    this.history.mapAll(fn);
    this.savedState = fn(this.savedState);
    this.emit("state");
  }

  setProtection(p: Protection | null) {
    this.protection = p;
    this.extraDirty = true;
    this.emit("state");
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

  /** Datei vorbereiten: Schutz behandeln, Anmerkungen übernehmen, in der Engine öffnen */
  private async prepare(bytes: Uint8Array, password?: string) {
    let eng: EngineDoc = await openPdf(bytes, password);
    let work = bytes;
    let protection: Protection | null = null;
    let readOnly = false;
    if (eng.encrypted) {
      if (eng.mayModify) {
        // Ändern ist erlaubt: zum Bearbeiten entschlüsseln, beim Speichern wieder schützen
        work = await unprotectPdf(bytes, password ?? "");
        protection = { user: password ?? "", owner: "", print: eng.mayPrint, copy: true, edit: true };
      } else {
        readOnly = true;
      }
    }
    const taken = readOnly ? { annots: new Map<number, Annot[]>(), bytes: null } : await readAnnots(work);
    const base = taken.bytes ?? work;
    if (base !== bytes) {
      await closePdf(eng.doc);
      eng = await openPdf(base);
    }
    return { eng, base, annots: taken.annots, protection, readOnly };
  }

  /** neues Dokument laden (ersetzt das bisherige) */
  async load(bytes: Uint8Array, name: string, path: string | null, password?: string) {
    const p = await this.prepare(bytes, password);
    await this.closeAll();
    const eng = p.eng;
    this.sources = [{ name, bytes: p.base, doc: eng.doc, editDoc: eng.doc, editKey: "[]", version: 0, pages: eng.pages }];
    this.path = path;
    this.name = name;
    this.protection = p.protection;
    this.readOnly = p.readOnly;
    this.mayPrint = eng.mayPrint;
    this.openPassword = password ?? "";
    this.fileMeta = await readMeta(p.readOnly ? null : p.base, bytes.length);
    this.structure = p.readOnly ? { outline: [], layers: [], attachments: [] } : await readStructure(p.base);
    this.hiddenLayers = new Set(this.structure.layers.filter((l) => !l.visible).map((l) => l.ref));
    this.defaultHidden = layerKey(this.hiddenLayers);
    const pages: PageRef[] = eng.pages.map((_, i) => ({ id: uid("p"), src: 0, index: i, rot: 0 }));
    const annots: Record<string, Annot[]> = {};
    for (const [i, list] of p.annots) if (pages[i]) annots[pages[i].id] = list;
    const st: DocState = { pages, annots, scales: {}, form: {} };
    this.history.reset(st);
    this.savedState = st;
    this.formWidgets = p.readOnly ? [] : await readFormFields(p.base);
    this.emit("open");
  }

  /** Dokument aus einer automatischen Sicherung wiederherstellen (gilt danach als ungespeichert) */
  async restore(snap: { name: string; path: string | null; sources: SourceFile[]; state: DocState; hiddenLayers: string[] }) {
    const opened = [];
    for (const src of snap.sources) opened.push({ ...src, eng: await openPdf(src.bytes) });
    await this.closeAll();
    this.sources = opened.map((o) => ({ name: o.name, bytes: o.bytes, doc: o.eng.doc, editDoc: o.eng.doc, editKey: "[]", version: 0, pages: o.eng.pages }));
    this.path = snap.path;
    this.name = snap.name;
    const base = this.sources[0].bytes;
    this.fileMeta = await readMeta(base, base.length);
    this.structure = await readStructure(base);
    this.defaultHidden = layerKey(new Set(this.structure.layers.filter((l) => !l.visible).map((l) => l.ref)));
    this.hiddenLayers = new Set(snap.hiddenLayers);
    this.formWidgets = await readFormFields(base);
    this.history.reset(snap.state);
    this.savedState = emptyState(); // ungespeichert
    this.emit("open");
    this.scheduleEdits();
  }

  /** weitere Datei als Quelle für einzufügende Seiten öffnen. Liefert Quelle und deren Anmerkungen je Seite */
  async addSource(bytes: Uint8Array, name: string, password?: string): Promise<{ src: number; annots: Map<number, Annot[]> }> {
    const p = await this.prepare(bytes, password);
    if (p.readOnly) {
      await closePdf(p.eng.doc);
      throw new Error("Das PDF ist gegen Änderungen geschützt; seine Seiten können nicht übernommen werden.");
    }
    this.sources.push({ name, bytes: p.base, doc: p.eng.doc, editDoc: p.eng.doc, editKey: "[]", version: 0, pages: p.eng.pages });
    return { src: this.sources.length - 1, annots: p.annots };
  }

  async closeAll() {
    await this.editChain;
    this.portal = null;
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
    this.protection = null;
    this.readOnly = false;
    this.mayPrint = true;
    this.fileMeta = {};
    this.structure = { outline: [], layers: [], attachments: [] };
    this.hiddenLayers = new Set();
    this.defaultHidden = "";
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

  // ---- Ebenen ----

  /** Ebene ein-/ausblenden (Anzeige und Druck; die Datei behält ihre Voreinstellung) */
  setLayerVisible(ref: string, visible: boolean) {
    if (visible) this.hiddenLayers.delete(ref);
    else this.hiddenLayers.add(ref);
    this.emit("layers");
    this.scheduleEdits();
  }

  private layersChanged() {
    return layerKey(this.hiddenLayers) !== this.defaultHidden;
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
        if (a.type !== "textedit" || (a.text === a.original && !a.color)) continue;
        const k = `${ref.index}:${a.start}`;
        if (seen.has(k)) continue; // dieselbe Seite doppelt eingefügt
        seen.add(k);
        out.push({ id: a.id, page: ref.index, start: a.start, count: a.count, original: a.original, text: a.text, ...(a.color ? { color: a.color } : {}) });
      }
    }
    return out.sort((x, y) => x.page - y.page || x.start - y.start);
  }

  /** Bearbeitete Fassung jeder Quelle passend zum Zustand halten (immer frisch vom Original) */
  private async syncEdits() {
    for (let i = 0; i < this.sources.length; i++) {
      const s = this.sources[i];
      const edits = this.editsOf(i);
      const layers = i === 0 && this.layersChanged();
      const key = JSON.stringify(edits) + (layers ? "|" + layerKey(this.hiddenLayers) : "");
      if (key === s.editKey) continue;
      let next = s.doc;
      if (edits.length) {
        const [doc, results] = await editText(s.doc, edits);
        next = doc;
        for (const r of results) this.editFonts.set(r.id, r);
      }
      if (layers) {
        // Ebenen ausblenden: Standardansicht in einer Kopie setzen und diese anzeigen
        const bytes = next === s.doc ? s.bytes : await savePdf(next);
        if (next !== s.doc) void closePdf(next);
        next = (await openPdf(await applyLayerVisibility(bytes, this.hiddenLayers))).doc;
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

  /** Quelldateien für Speichern/Drucken: mit Textänderungen aus PDFium.
   *  forPrint: ausgeblendete Ebenen auch im Druck ausblenden (beim Speichern bleibt die Datei-Voreinstellung) */
  async exportSources(o: { forPrint?: boolean } = {}): Promise<SourceFile[]> {
    await this.editChain;
    return Promise.all(
      this.sources.map(async (s, i) => {
        const edits = this.editsOf(i);
        let bytes = s.bytes;
        if (edits.length) {
          const [doc] = await editText(s.doc, edits);
          bytes = await savePdf(doc);
          void closePdf(doc);
        }
        if (o.forPrint && i === 0 && this.layersChanged()) bytes = await applyLayerVisibility(bytes, this.hiddenLayers);
        return { name: s.name, bytes };
      }),
    );
  }

  markSaved(path: string, name: string) {
    this.path = path;
    this.name = name;
    this.savedState = this.state;
    this.extraDirty = false;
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
    const changed = { ...a, modified: new Date().toISOString() };
    this.setAnnots(pageId, this.annotsOf(pageId).map((x) => (x.id === a.id ? changed : x)));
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

/** Eigenschaften und technische Angaben der Datei lesen */
async function readMeta(bytes: Uint8Array | null, size: number): Promise<Record<string, string>> {
  const out: Record<string, string> = { size: String(size) };
  if (!bytes) return out;
  try {
    const { PDFDocument } = await import("pdf-lib");
    const d = await PDFDocument.load(bytes, { updateMetadata: false });
    const fmt = (x?: Date) => (x ? x.toLocaleString("de-DE") : "");
    Object.assign(out, {
      title: d.getTitle() ?? "",
      author: d.getAuthor() ?? "",
      subject: d.getSubject() ?? "",
      keywords: d.getKeywords() ?? "",
      creator: d.getCreator() ?? "",
      producer: d.getProducer() ?? "",
      created: fmt(d.getCreationDate()),
      modified: fmt(d.getModificationDate()),
      version: new TextDecoder().decode(bytes.subarray(0, 16)).match(/%PDF-(\d\.\d)/)?.[1] ?? "",
    });
  } catch {
    /* ohne Angaben */
  }
  return out;
}

const layerKey = (s: Set<string>) => [...s].sort().join(",");
