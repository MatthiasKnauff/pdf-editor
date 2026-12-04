// Seitenleiste mit Miniaturen: Auswahl, Drag & Drop zum Umsortieren, Dateien hineinziehen

import type { Session } from "../core/session";
import type { Viewer } from "./viewer";
import { el } from "../ui/dialog";

export interface ThumbHooks {
  /** Seiten-IDs an neue Position (Index vor dem Einfügen) verschieben */
  move(ids: string[], toIndex: number): void;
  /** PDF-Dateien an Position einfügen (aus dem Explorer gezogen) */
  dropFiles(files: File[], toIndex: number): void;
  contextMenu(ids: string[], x: number, y: number): void;
}

/** Datenart beim Ziehen von Seiten (Seiten-IDs als JSON) */
export const PAGES_TYPE = "application/x-pdf-pages";

export class Thumbnails {
  readonly el: HTMLDivElement;
  selected = new Set<string>();
  private anchor: string | null = null;
  private items = new Map<string, HTMLDivElement>();
  private dropMarker = el("div", { class: "drop-marker" });
  /** Seitenleiste, aus der gerade Seiten gezogen werden (verschieben in derselben, kopieren in eine andere) */
  static dragging: Thumbnails | null = null;

  constructor(private session: Session, private viewer: Viewer, private hooks: ThumbHooks) {
    this.el = el("div", { class: "thumbs" });
    this.el.addEventListener("dragover", (e) => this.dragOver(e));
    this.el.addEventListener("dragleave", (e) => {
      if (e.target === this.el) this.dropMarker.remove();
    });
    this.el.addEventListener("drop", (e) => this.drop(e));
  }

  /** ausgewählte Seiten in Dokumentreihenfolge; ohne Auswahl die aktuelle Seite */
  selection(): string[] {
    const pages = this.session.state.pages;
    const ids = pages.filter((p) => this.selected.has(p.id)).map((p) => p.id);
    if (ids.length) return ids;
    const cur = pages[this.viewer.currentIndex];
    return cur ? [cur.id] : [];
  }

  /** Breite der Seitenleiste geändert: Bilder in passender Auflösung neu zeichnen */
  resized() {
    this.items.clear();
    this.rebuild();
  }

  rebuild() {
    const pages = this.session.state.pages;
    const alive = new Set(pages.map((p) => p.id));
    for (const id of [...this.selected]) if (!alive.has(id)) this.selected.delete(id);
    const old = this.items;
    this.items = new Map();
    this.dropMarker.remove();
    // an Ort und Stelle angleichen statt alles neu einzusetzen: die Liste steht nie leer, die Rollposition bleibt
    pages.forEach((ref, i) => {
      let item = old.get(ref.id);
      const ver = ref.src >= 0 ? this.session.sources[ref.src].version : 0;
      const key = `${ref.src}:${ref.index}:${ref.rot}:${ver}`;
      if (!item || item.dataset.key !== key) item = this.createItem(ref.id, key);
      (item.querySelector(".num") as HTMLElement).textContent = String(i + 1);
      item.classList.toggle("selected", this.selected.has(ref.id));
      this.items.set(ref.id, item);
      if (this.el.children[i] !== item) this.el.insertBefore(item, this.el.children[i] ?? null);
    });
    while (this.el.children.length > pages.length) this.el.lastElementChild!.remove();
    this.markCurrent(this.viewer.currentIndex);
  }

  private createItem(id: string, key: string) {
    const ref = this.session.pageOf(id)!;
    const canvas = el("canvas");
    const box = el("div", { class: "thumb-img" }, canvas);
    const item = el("div", { class: "thumb", draggable: "true", "data-id": id, "data-key": key }, box, el("div", { class: "num" }));
    // Seitenverhältnis sofort setzen, Bild kommt später
    const vp = this.session.viewport(ref, 1);
    // Breite folgt der Seitenleiste (--thumb-w); Bild in doppelter Auflösung der aktuellen Breite
    const w = 2 * (parseInt(getComputedStyle(this.el).getPropertyValue("--thumb-w"), 10) || 112);
    canvas.width = w;
    canvas.height = Math.round((w * vp.height) / vp.width);
    canvas.style.width = "var(--thumb-w, 112px)";
    canvas.style.height = "auto";
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    void this.viewer.preview(ref).then((c) => {
      if (c) ctx.drawImage(c, 0, 0, canvas.width, canvas.height);
    });
    item.addEventListener("click", (e) => this.click(id, e));
    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (!this.selected.has(id)) {
        this.selected = new Set([id]);
        this.markSelected();
      }
      this.hooks.contextMenu(this.selection(), e.clientX, e.clientY);
    });
    item.addEventListener("dragstart", (e) => {
      if (!this.selected.has(id)) {
        this.selected = new Set([id]);
        this.markSelected();
      }
      e.dataTransfer!.setData(PAGES_TYPE, JSON.stringify(this.selection()));
      e.dataTransfer!.effectAllowed = "copyMove"; // verschieben hier, kopieren in ein anderes Register
      Thumbnails.dragging = this;
    });
    item.addEventListener("dragend", () => {
      Thumbnails.dragging = null;
      this.dropMarker.remove();
    });
    return item;
  }

  private click(id: string, e: MouseEvent) {
    const pages = this.session.state.pages;
    if (e.shiftKey && this.anchor) {
      const a = pages.findIndex((p) => p.id === this.anchor);
      const b = pages.findIndex((p) => p.id === id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      this.selected = new Set(pages.slice(lo, hi + 1).map((p) => p.id));
    } else if (e.ctrlKey || e.metaKey) {
      if (this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
      this.anchor = id;
    } else {
      this.selected = new Set([id]);
      this.anchor = id;
      this.viewer.goTo(pages.findIndex((p) => p.id === id));
    }
    this.markSelected();
  }

  /** Auswahl nur an den vorhandenen Bildern zeigen – kein Neuaufbau der Liste: der baute alle Bilder neu ein, die Leiste
   *  stand kurz leer und sprang nach oben (04.12.2026, Strg+Klick weiter unten) */
  private markSelected() {
    for (const [k, item] of this.items) item.classList.toggle("selected", this.selected.has(k));
  }

  markCurrent(index: number) {
    const id = this.session.state.pages[index]?.id;
    for (const [k, item] of this.items) item.classList.toggle("current", k === id);
    const cur = id ? this.items.get(id) : null;
    if (cur) {
      const r = cur.getBoundingClientRect();
      const hr = this.el.getBoundingClientRect();
      if (r.top < hr.top || r.bottom > hr.bottom) cur.scrollIntoView({ block: "nearest" });
    }
  }

  private dropIndex(e: DragEvent): number {
    const items = [...this.items.values()];
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) return i;
    }
    return items.length;
  }

  private dragOver(e: DragEvent) {
    const types = e.dataTransfer?.types ?? [];
    if (!types.includes(PAGES_TYPE) && !types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = Thumbnails.dragging === this ? "move" : "copy";
    const idx = this.dropIndex(e);
    const items = [...this.items.values()];
    const ref = items[idx];
    if (ref) this.el.insertBefore(this.dropMarker, ref);
    else this.el.append(this.dropMarker);
  }

  private drop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    const idx = this.dropIndex(e);
    this.dropMarker.remove();
    const raw = e.dataTransfer?.getData(PAGES_TYPE);
    if (raw) {
      this.hooks.move(JSON.parse(raw) as string[], idx);
      return;
    }
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.name.toLowerCase().endsWith(".pdf"));
    if (files.length) this.hooks.dropFiles(files, idx);
  }
}
