// Suche im Text aller Seiten (inkl. Texterkennung)

import type { Session } from "../core/session";
import type { Rect } from "../core/types";
import type { Viewer } from "../view/viewer";
import type { TextRun } from "../core/engine";
import { el } from "../ui/dialog";
import { icon } from "../ui/icons";

export interface Hit {
  pageId: string;
  rect: Rect;
}

/** Treffer innerhalb eines Textstücks in ein Rechteck umrechnen */
export function hitRect(run: TextRun, from: number, to: number): Rect {
  const [x0, y0, x1, y1] = run.bbox;
  const a = run.angle;
  if (Math.abs(a) > 1 || !run.xs.length) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const left = run.xs[Math.min(from, run.xs.length - 1)][0];
  const right = run.xs[Math.min(to - 1, run.xs.length - 1)][1];
  return { x: left, y: y0, w: Math.max(1, right - left), h: y1 - y0 };
}

const norm = (s: string) => s.toLocaleLowerCase("de-DE");

export class Search {
  readonly el: HTMLDivElement;
  private input: HTMLInputElement;
  private count: HTMLSpanElement;
  hits: Hit[] = [];
  index = -1;
  private token = 0;

  constructor(private session: Session, private viewer: Viewer, private redraw: () => void) {
    this.input = el("input", { type: "search", placeholder: "Suchen …", spellcheck: "false" }) as HTMLInputElement;
    this.count = el("span", { class: "muted count" });
    const prev = el("button", { class: "icon-btn", title: "Vorheriger Treffer (Umschalt+F3)" }, icon("up", 16));
    const next = el("button", { class: "icon-btn", title: "Nächster Treffer (F3)" }, icon("down", 16));
    const close = el("button", { class: "icon-btn", title: "Suche schließen (Esc)" }, icon("close", 16));
    this.el = el("div", { class: "searchbar hidden" }, icon("search", 16), this.input, this.count, prev, next, close);
    let timer = 0;
    this.input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void this.run(), 250);
    });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.step(e.shiftKey ? -1 : 1);
      if (e.key === "Escape") this.hide();
      e.stopPropagation();
    });
    prev.onclick = () => this.step(-1);
    next.onclick = () => this.step(1);
    close.onclick = () => this.hide();
  }

  get visible() {
    return !this.el.classList.contains("hidden");
  }

  show() {
    this.el.classList.remove("hidden");
    this.input.focus();
    this.input.select();
  }

  hide() {
    this.el.classList.add("hidden");
    this.hits = [];
    this.index = -1;
    this.redraw();
  }

  hitsOf(pageId: string): Rect[] {
    return this.hits.filter((h) => h.pageId === pageId).map((h) => h.rect);
  }

  current(): Hit | null {
    return this.hits[this.index] ?? null;
  }

  async run() {
    const q = norm(this.input.value.trim());
    const token = ++this.token;
    this.hits = [];
    this.index = -1;
    if (!q) {
      this.count.textContent = "";
      this.redraw();
      return;
    }
    this.count.textContent = "sucht …";
    for (const ref of this.session.state.pages) {
      const runs = await this.session.text(ref);
      if (token !== this.token) return;
      const ocr = (this.session.annotsOf(ref.id).find((a) => a.type === "ocr") as Extract<import("../core/types").Annot, { type: "ocr" }> | undefined)?.words ?? [];
      for (const run of runs) {
        const t = norm(run.text);
        let i = t.indexOf(q);
        while (i >= 0) {
          this.hits.push({ pageId: ref.id, rect: hitRect(run, i, i + q.length) });
          i = t.indexOf(q, i + Math.max(1, q.length));
        }
      }
      for (const w of ocr) if (norm(w.text).includes(q)) this.hits.push({ pageId: ref.id, rect: w.rect });
    }
    this.count.textContent = this.hits.length ? `${this.hits.length} Treffer` : "keine Treffer";
    if (this.hits.length) {
      // ab der aktuellen Seite weitersuchen
      const cur = this.viewer.currentIndex;
      const order = this.session.state.pages.map((p) => p.id);
      const k = this.hits.findIndex((h) => order.indexOf(h.pageId) >= cur);
      this.index = Math.max(0, k);
      this.reveal();
    }
    this.redraw();
  }

  step(dir: number) {
    if (!this.hits.length) return;
    this.index = (this.index + dir + this.hits.length) % this.hits.length;
    this.count.textContent = `${this.index + 1} von ${this.hits.length}`;
    this.reveal();
    this.redraw();
  }

  private reveal() {
    const h = this.current();
    if (!h) return;
    const idx = this.session.state.pages.findIndex((p) => p.id === h.pageId);
    this.viewer.goTo(idx, { x: h.rect.x + h.rect.w / 2, y: h.rect.y + h.rect.h / 2 });
  }
}
