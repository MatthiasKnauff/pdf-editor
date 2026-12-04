// Seitenansicht: fortlaufende Seiten, Zoom, Kachel-Darstellung über PDFium

import type { Session } from "../core/session";
import type { PageRef, Pt, Rect } from "../core/types";
import type { PageViewport } from "../core/viewport";
import type { TextRun } from "../core/engine";
import { renderAnnotLayer } from "./annotRender";
import { buildTextLayer, ocrRuns } from "./textLayer";
/** Stand des erkannten Texts einer Seite: Zahl der Wörter und Zeichen (ändert sich bei neuer Erkennung und beim Berichtigen) */
const ocrStand = (w: { text: string }[]) => `${w.length}:${w.reduce((n, x) => n + x.text.length * 31 + x.text.charCodeAt(0), 0)}`;
import { buildFormLayer, syncFormLayer } from "./formLayer";

const TILE = 512; // Kachelgröße in CSS-Pixeln
const GAP = 16;
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 16;

export interface PageView {
  ref: PageRef;
  el: HTMLDivElement;
  vp: PageViewport; // CSS-Pixel
  tiles: HTMLDivElement;
  preview: HTMLCanvasElement;
  textEl: HTMLDivElement;
  svg: SVGSVGElement;
  formEl: HTMLDivElement;
  tileMap: Map<string, HTMLCanvasElement>;
  textBuilt: number; // Zoom-Generation der Textebene
  formBuilt: number;
  runs?: TextRun[];
  ocrN?: string; // Stand des erkannten Texts in der Textebene
}

export interface ViewerHooks {
  /** Zusatzinfos zum Zeichnen der Anmerkungen (Auswahl, Entwurf, Suchtreffer) */
  overlay(pageId: string): { selected?: string | null; draft?: import("../core/types").Annot | null; hidden?: string | null; hits?: Rect[]; current?: Rect | null; ocr?: ((w: import("../core/types").OcrWord) => "rot" | "orange" | null) | null; mehr?: string[]; weg?: Set<string> | null; rahmen?: Rect | null; versatz?: { ids: Set<string>; dx: number; dy: number } | null };
  /** braucht das aktuelle Werkzeug die Textebene? */
  wantsText(): boolean;
  onPageChange(index: number): void;
  onZoom(scale: number): void;
}

export class Viewer {
  readonly scroller: HTMLDivElement;
  readonly content: HTMLDivElement;
  scale = 1; // CSS-Pixel pro PDF-Punkt
  pages: PageView[] = [];
  private gen = 0;
  private queue: { pv: PageView; key: string; gen: number; x: number; y: number; w: number; h: number; dpr: number }[] = [];
  private running = 0;
  private previews = new Map<string, Promise<HTMLCanvasElement | null>>();
  private raf = 0;
  currentIndex = 0;

  constructor(private session: Session, host: HTMLElement, private hooks: ViewerHooks) {
    this.scroller = document.createElement("div");
    this.scroller.className = "viewer";
    this.content = document.createElement("div");
    this.content.className = "pages";
    this.scroller.append(this.content);
    host.append(this.scroller);
    this.scroller.addEventListener("scroll", () => this.schedule(), { passive: true });
    new ResizeObserver(() => this.schedule()).observe(this.scroller);
    this.scroller.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0022);
        this.zoomAt(this.scale * factor, { x: e.clientX, y: e.clientY });
      },
      { passive: false },
    );
  }

  get dpr() {
    return Math.min(window.devicePixelRatio || 1, 3);
  }

  /** Seiten neu aufbauen (nach Öffnen oder Seitenänderungen) */
  rebuild() {
    const keepScroll = this.scroller.scrollTop;
    const oldById = new Map(this.pages.map((p) => [p.ref.id, p]));
    this.pages = this.session.state.pages.map((ref) => {
      const old = oldById.get(ref.id);
      if (old && old.ref.rot === ref.rot && old.ref.src === ref.src && old.ref.index === ref.index) {
        old.ref = ref;
        return old;
      }
      return this.createPage(ref);
    });
    this.content.replaceChildren(...this.pages.map((p) => p.el));
    this.layout();
    this.scroller.scrollTop = keepScroll;
    this.schedule();
  }

  clear() {
    this.pages = [];
    this.content.replaceChildren();
    this.previews.clear();
    this.queue = [];
  }

  private createPage(ref: PageRef): PageView {
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.id = ref.id;
    const preview = document.createElement("canvas");
    preview.className = "preview";
    const tiles = document.createElement("div");
    tiles.className = "tiles";
    const textEl = document.createElement("div");
    textEl.className = "textLayer";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("annots");
    const formEl = document.createElement("div");
    formEl.className = "formLayer";
    el.append(preview, tiles, textEl, svg, formEl);
    const pv: PageView = { ref, el, vp: this.session.viewport(ref, this.scale), tiles, preview, textEl, svg, formEl, tileMap: new Map(), textBuilt: -1, formBuilt: -1 };
    this.loadPreview(pv);
    return pv;
  }

  /** kleines Vorschaubild (unscharf), bis die scharfen Kacheln da sind; auch für die Miniaturen */
  preview(ref: PageRef): Promise<HTMLCanvasElement | null> {
    const ver = ref.src >= 0 ? this.session.sources[ref.src].version : 0;
    const key = `${ref.src}:${ref.index}:${ref.rot}:${ref.size?.w ?? ""}:${ver}`;
    let p = this.previews.get(key);
    if (!p) {
      if (ref.src === -1) {
        p = Promise.resolve(null);
      } else {
        const vp1 = this.session.viewport(ref, 1);
        const sc = 360 / Math.max(vp1.width, vp1.height);
        p = this.session
          .renderPage(ref, sc)
          .then((r) => r.canvas)
          .catch(() => null);
      }
      this.previews.set(key, p);
    }
    return p;
  }

  private async loadPreview(pv: PageView) {
    const c = await this.preview(pv.ref);
    if (!c) return;
    pv.preview.width = c.width;
    pv.preview.height = c.height;
    pv.preview.getContext("2d")!.drawImage(c, 0, 0);
  }

  /** Größen setzen (nach Zoom/Drehung) */
  layout() {
    this.gen++;
    for (const pv of this.pages) {
      pv.vp = this.session.viewport(pv.ref, this.scale);
      pv.el.style.width = `${pv.vp.width}px`;
      pv.el.style.height = `${pv.vp.height}px`;
      pv.el.style.setProperty("--total-scale-factor", String(this.scale));
      pv.tiles.replaceChildren();
      pv.tileMap.clear();
      pv.textBuilt = -1;
      pv.formBuilt = -1;
    }
    this.content.style.gap = `${GAP}px`;
    this.queue = [];
    this.redrawAnnots();
  }

  // ---- Zoom ----
  setZoom(scale: number) {
    this.zoomAt(scale, null);
  }

  zoomAt(scale: number, client: Pt | null) {
    scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
    if (Math.abs(scale - this.scale) < 1e-4) return;
    const r = this.scroller.getBoundingClientRect();
    const anchor = client ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    // Punkt unter dem Mauszeiger merken
    const before = this.locate(anchor);
    this.scale = scale;
    this.layout();
    if (before) {
      const pv = this.pages[before.index];
      const v = pv.vp.toView(before.pdf);
      const pr = pv.el.getBoundingClientRect();
      this.scroller.scrollLeft += pr.left + v.x - anchor.x;
      this.scroller.scrollTop += pr.top + v.y - anchor.y;
    }
    this.hooks.onZoom(scale);
    this.schedule();
  }

  fitWidth() {
    const ref = this.pages[this.currentIndex]?.ref ?? this.pages[0]?.ref;
    if (!ref) return;
    const vp = this.session.viewport(ref, 1);
    this.setZoom((this.scroller.clientWidth - 48) / vp.width);
  }

  fitPage() {
    const ref = this.pages[this.currentIndex]?.ref ?? this.pages[0]?.ref;
    if (!ref) return;
    const vp = this.session.viewport(ref, 1);
    const index = this.currentIndex;
    this.setZoom(Math.min((this.scroller.clientWidth - 48) / vp.width, (this.scroller.clientHeight - 32) / vp.height));
    this.goTo(index);
  }

  /** Bildschirmpunkt -> Seite und PDF-Koordinate */
  locate(client: Pt): { index: number; pv: PageView; view: Pt; pdf: Pt } | null {
    for (let i = 0; i < this.pages.length; i++) {
      const pv = this.pages[i];
      const r = pv.el.getBoundingClientRect();
      if (client.y >= r.top - GAP / 2 && client.y <= r.bottom + GAP / 2 && client.x >= r.left - 200 && client.x <= r.right + 200) {
        const view = { x: client.x - r.left, y: client.y - r.top };
        return { index: i, pv, view, pdf: pv.vp.toPdf(view) };
      }
    }
    return null;
  }

  pageView(id: string) {
    return this.pages.find((p) => p.ref.id === id);
  }

  goTo(index: number, pdfPoint?: Pt) {
    const pv = this.pages[index];
    if (!pv) return;
    let top = pv.el.offsetTop - 12;
    if (pdfPoint) {
      const v = pv.vp.toView(pdfPoint);
      top = pv.el.offsetTop + v.y - this.scroller.clientHeight / 3;
      this.scroller.scrollLeft = pv.el.offsetLeft + v.x - this.scroller.clientWidth / 2;
    }
    this.scroller.scrollTop = top;
    this.schedule();
  }

  // ---- Darstellung ----
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.update();
    });
  }

  private update() {
    const sr = this.scroller.getBoundingClientRect();
    const margin = sr.height * 0.5;
    let best = -1;
    let bestVis = -1;
    const dpr = this.dpr;
    const wanted: typeof this.queue = [];
    this.pages.forEach((pv, i) => {
      const r = pv.el.getBoundingClientRect();
      const top = Math.max(r.top, sr.top - margin);
      const bottom = Math.min(r.bottom, sr.bottom + margin);
      const visibleH = Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top);
      if (visibleH > bestVis) {
        bestVis = visibleH;
        best = i;
      }
      if (bottom <= top) {
        // weit weg: Speicher freigeben
        if (pv.tileMap.size && (r.bottom < sr.top - 3 * sr.height || r.top > sr.bottom + 3 * sr.height)) {
          pv.tiles.replaceChildren();
          pv.tileMap.clear();
        }
        return;
      }
      // Textebene und Formularfelder für sichtbare Seiten
      if (this.hooks.wantsText() && pv.textBuilt !== this.gen) {
        pv.textBuilt = this.gen;
        this.session.text(pv.ref).then((runs) => {
          pv.runs = runs;
          // dazu der erkannte Text (Texterkennung) – am Stück markierbar wie gewöhnlicher Text
          // (nur, wo die Seite selbst kaum Text hat – sonst stünde alles doppelt in der Auswahl)
          const ocr = runs.reduce((n, r) => n + r.text.trim().length, 0) < 20 ? this.ocrWorte(pv.ref.id) : [];
          pv.ocrN = ocrStand(ocr);
          if (pv.textBuilt === this.gen) buildTextLayer(pv.textEl, ocr.length ? [...runs, ...ocrRuns(ocr)] : runs, pv.vp);
        });
      }
      if (pv.formBuilt !== this.gen) {
        pv.formBuilt = this.gen;
        buildFormLayer(pv.formEl, this.session, pv.ref, pv.vp);
      }
      if (pv.ref.src === -1) return;
      const x0 = Math.max(0, sr.left - r.left);
      const x1 = Math.min(r.width, sr.right - r.left);
      const y0 = Math.max(0, top - r.top);
      const y1 = Math.min(r.height, bottom - r.top);
      const fullW = Math.round(pv.vp.width * dpr);
      const fullH = Math.round(pv.vp.height * dpr);
      for (let ty = Math.floor(y0 / TILE); ty * TILE < y1; ty++) {
        for (let tx = Math.floor(x0 / TILE); tx * TILE < x1; tx++) {
          const key = `${tx}:${ty}`;
          if (pv.tileMap.has(key)) continue;
          const x = Math.round(tx * TILE * dpr);
          const y = Math.round(ty * TILE * dpr);
          const w = Math.min(Math.round((tx + 1) * TILE * dpr), fullW) - x;
          const h = Math.min(Math.round((ty + 1) * TILE * dpr), fullH) - y;
          if (w <= 0 || h <= 0) continue;
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          c.style.left = `${x / dpr}px`;
          c.style.top = `${y / dpr}px`;
          c.style.width = `${w / dpr}px`;
          c.style.height = `${h / dpr}px`;
          pv.tileMap.set(key, c);
          wanted.push({ pv, key, gen: this.gen, x, y, w, h, dpr });
        }
      }
    });
    // sichtbare Mitte zuerst
    const mid = sr.top + sr.height / 2;
    wanted.sort((a, b) => Math.abs(a.pv.el.getBoundingClientRect().top + a.y / a.dpr - mid) - Math.abs(b.pv.el.getBoundingClientRect().top + b.y / b.dpr - mid));
    this.queue = [...wanted, ...this.queue.filter((j) => j.gen === this.gen)];
    this.pump();
    if (best >= 0 && best !== this.currentIndex) {
      this.currentIndex = best;
      this.hooks.onPageChange(best);
    }
  }

  private pump() {
    while (this.running < 2 && this.queue.length) {
      const job = this.queue.shift()!;
      if (job.gen !== this.gen || job.pv.tileMap.get(job.key) === undefined) continue;
      this.running++;
      const vpDev = this.session.viewport(job.pv.ref, this.scale * job.dpr);
      this.session
        .tile(job.pv.ref, vpDev, job.x, job.y, job.w, job.h)
        .then((img) => {
          const c = job.pv.tileMap.get(job.key);
          if (!img || !c || job.gen !== this.gen) return;
          c.getContext("2d")!.putImageData(img, 0, 0);
          job.pv.tiles.append(c);
        })
        .catch(() => job.pv.tileMap.delete(job.key))
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }

  /** Seiten einer Quelle neu zeichnen (Seiteninhalt hat sich durch Textänderungen geändert) */
  invalidateSource(src: number) {
    for (const pv of this.pages) {
      if (pv.ref.src !== src) continue;
      pv.tileMap.clear();
      pv.textBuilt = -1;
      // alte Kacheln stehen lassen, bis die neuen da sind (kein Flackern)
      const old = [...pv.tiles.children];
      void this.loadPreview(pv);
      setTimeout(() => old.forEach((c) => c.remove()), 400);
    }
    this.schedule();
  }

  private ocrWorte(pageId: string) {
    return this.session.annotsOf(pageId).flatMap((a) => (a.type === "ocr" ? a.words : []));
  }

  /** Anmerkungsebene einer Seite neu zeichnen */
  redrawAnnots(pageId?: string) {
    for (const pv of this.pages) {
      if (pageId && pv.ref.id !== pageId) continue;
      // Texterkennung neu gelaufen oder Wort berichtigt: Textebene neu
      if (pv.textBuilt >= 0 && ocrStand(this.ocrWorte(pv.ref.id)) !== (pv.ocrN ?? "")) { pv.textBuilt = -1; this.schedule(); }
      renderAnnotLayer(pv.svg, this.session.annotsOf(pv.ref.id), pv.vp, {
        scale: this.session.state.scales[pv.ref.id],
        ...this.hooks.overlay(pv.ref.id),
      });
    }
  }

  /** Textebene neu aufbauen (z. B. Werkzeugwechsel) */
  refreshText() {
    for (const pv of this.pages) {
      if (!this.hooks.wantsText()) {
        pv.textEl.replaceChildren();
        pv.textBuilt = -1;
      }
    }
    this.schedule();
  }

  /** Formularwerte in den vorhandenen Feldern aktualisieren */
  refreshForms() {
    for (const pv of this.pages) syncFormLayer(pv.formEl, this.session);
  }
}
