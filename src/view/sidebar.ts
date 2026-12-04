// Seitenleiste wie in Acrobat: Seiten, Lesezeichen, Kommentare, Ebenen, Anhänge

import type { Session } from "../core/session";
import type { Annot } from "../core/types";
import type { OutlineItem } from "../core/structure";
import { annotContents } from "../core/annotations";
import { el } from "../ui/dialog";
import { icon, type IconName } from "../ui/icons";

export type SidePanel = "pages" | "bookmarks" | "comments" | "layers" | "attachments" | "portal" | "runde";

export interface SidebarHooks {
  /** aktuelle Sitzung und Seitenansicht des aktiven Registers */
  session(): Session;
  goToPage(index: number): void;
  showAnnot(pageId: string, a: Annot): void;
  saveAttachment(i: number): void;
  openAttachment(i: number): void;
  /** Breite wurde gezogen (Vorschaubilder neu zeichnen) */
  resized(): void;
  /** Inhalt des Bereichs „Bauportal“ (behält seinen Zustand, wird nur einmal eingesetzt) */
  portal(): HTMLElement;
  /** Zusammenarbeit an einem Plan aus dem Bauportal: Inhalt, gibt es sie beim aktiven Register, Leiste offen/zu */
  runde(): HTMLElement;
  rundeDa(): boolean;
  rundeOffen(an: boolean): void;
}

const TYPE_ICON: Partial<Record<Annot["type"], IconName>> = {
  ink: "ink", line: "line", arrow: "arrow", rect: "rect", ellipse: "ellipse", cloud: "cloud", check: "check", cross: "cross", highlight: "highlight", underline: "underline",
  strike: "strike", text: "text", note: "note", image: "signature", stamp: "stamp", textedit: "textEdit", measure: "measure", area: "area",
};
const TYPE_LABEL: Partial<Record<Annot["type"], string>> = {
  ink: "Freihand", line: "Linie", arrow: "Pfeil", rect: "Rechteck", ellipse: "Ellipse", cloud: "Wolke", check: "Haken", cross: "Kreuz", highlight: "Markierung", underline: "Unterstreichung",
  strike: "Durchstreichung", text: "Textfeld", note: "Kommentar", image: "Bild/Unterschrift", stamp: "Stempel", textedit: "Textänderung",
  measure: "Länge", area: "Fläche",
};

const LAYOUT = "pdfeditor.sidebar";

export class Sidebar {
  readonly el: HTMLElement;
  readonly pagesHost: HTMLElement;
  private tabs = new Map<SidePanel, HTMLButtonElement>();
  private panels = new Map<SidePanel, HTMLElement>();
  private filter = "";
  active: SidePanel = "pages";

  constructor(private hooks: SidebarHooks) {
    const tabRow = el("div", { class: "side-tabs", role: "tablist" });
    const defs: [SidePanel, IconName, string][] = [
      ["pages", "files", "Seiten"],
      ["bookmarks", "bookmark", "Lesezeichen"],
      ["comments", "messages", "Kommentare"],
      ["layers", "layers", "Ebenen"],
      ["attachments", "paperclip", "Anhänge"],
      ["portal", "portal", "Bauportal"],
      ["runde", "users", "Zusammenarbeit"],
    ];
    const host = el("div", { class: "side-panels" });
    for (const [id, ic, label] of defs) {
      const b = el("button", { class: "side-tab", title: label, role: "tab" }, icon(ic, 18));
      b.onclick = () => this.show(id);
      tabRow.append(b);
      this.tabs.set(id, b);
      const panel = el("div", { class: "side-panel" });
      panel.append(el("div", { class: "side-head" }, label));
      host.append(panel);
      this.panels.set(id, panel);
    }
    this.pagesHost = this.panels.get("pages")!;
    this.panels.get("portal")!.append(hooks.portal());
    this.panels.get("runde")!.append(hooks.runde());
    // Breite am rechten Rand ziehen
    const grip = el("div", { class: "side-grip", title: "Breite ziehen" });
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = this.width;
      const move = (m: PointerEvent) => this.setWidth(w0 + m.clientX - x0);
      const up = () => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
        this.saveLayout();
        this.hooks.resized();
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
    });
    this.el = el("div", { class: "sidebar" }, tabRow, host, grip);
    // Inhalte erst beim ersten refresh(): beim Programmstart gibt es noch kein Dokument
    this.tabs.get("pages")!.classList.add("on");
    this.pagesHost.classList.add("active");
    try {
      const l = JSON.parse(localStorage.getItem(LAYOUT) ?? "{}") as { width?: number; collapsed?: boolean };
      if (l.width) this.width = l.width;
      this.collapsed = !!l.collapsed;
    } catch {
      /* Vorgabe */
    }
    this.setWidth(this.width);
    this.el.classList.toggle("collapsed", this.collapsed);
  }

  /** Breite des Inhaltsbereichs (ohne die Symbolleiste) */
  private width = 190;
  /** nur die Symbolleiste zeigen */
  private collapsed = false;

  private setWidth(w: number) {
    this.width = Math.round(Math.max(150, Math.min(600, w)));
    this.el.style.setProperty("--side-w", `${this.width}px`);
    this.el.style.setProperty("--thumb-w", `${this.width - 78}px`);
  }

  private saveLayout() {
    try {
      localStorage.setItem(LAYOUT, JSON.stringify({ width: this.width, collapsed: this.collapsed }));
    } catch {
      /* egal */
    }
  }

  show(id: SidePanel) {
    // Klick auf das offene Register klappt den Bereich zu, jeder Klick sonst öffnet ihn
    this.collapsed = id === this.active && !this.collapsed;
    this.el.classList.toggle("collapsed", this.collapsed);
    this.saveLayout();
    this.active = id;
    for (const [k, b] of this.tabs) b.classList.toggle("on", k === id);
    for (const [k, p] of this.panels) p.classList.toggle("active", k === id);
    this.hooks.rundeOffen(id === "runde" && !this.collapsed);
    this.refresh();
  }

  /** Inhalte neu aufbauen (Register gewechselt, Dokument geändert) */
  refresh() {
    const s = this.hooks.session();
    const st = s.structure;
    // nur sinnvolle Register zeigen; ohne Dokument (Startseite) nur das Bauportal
    const open = s.isOpen;
    this.tabs.get("pages")!.classList.toggle("hidden", !open);
    this.tabs.get("comments")!.classList.toggle("hidden", !open);
    this.tabs.get("bookmarks")!.classList.toggle("hidden", !st.outline.length);
    this.tabs.get("layers")!.classList.toggle("hidden", !st.layers.length);
    this.tabs.get("attachments")!.classList.toggle("hidden", !st.attachments.length);
    this.tabs.get("runde")!.classList.toggle("hidden", !this.hooks.rundeDa());
    if (this.tabs.get(this.active)!.classList.contains("hidden")) return this.show(open ? "pages" : "portal");
    if (this.active === "bookmarks") this.renderBookmarks();
    if (this.active === "comments") this.renderComments();
    if (this.active === "layers") this.renderLayers();
    if (this.active === "attachments") this.renderAttachments();
  }

  private body(id: SidePanel) {
    const p = this.panels.get(id)!;
    p.querySelector(".side-body")?.remove();
    const b = el("div", { class: "side-body" });
    p.append(b);
    return b;
  }

  /** Seitenindex der Datei -> Position im Dokument (Seiten können umsortiert/gelöscht sein) */
  private docIndex(fileIndex: number | null): number {
    if (fileIndex === null) return -1;
    return this.hooks.session().state.pages.findIndex((p) => p.src === 0 && p.index === fileIndex);
  }

  private renderBookmarks() {
    const body = this.body("bookmarks");
    const tree = (items: OutlineItem[], depth: number): HTMLElement => {
      const ul = el("ul", { class: "bm-list" });
      for (const it of items) {
        const target = this.docIndex(it.page);
        const li = el("li");
        const row = el("div", { class: "bm" + (target < 0 ? " dead" : ""), style: `padding-left:${6 + depth * 14}px`, title: target < 0 ? "Ziel nicht (mehr) im Dokument" : `Seite ${target + 1}` });
        const twisty = el("button", { class: "bm-twisty" + (it.children.length ? "" : " empty") }, icon("chevronRight", 14));
        const sub = it.children.length ? tree(it.children, depth + 1) : null;
        if (sub) sub.classList.add("hidden");
        twisty.onclick = (e) => {
          e.stopPropagation();
          sub?.classList.toggle("hidden");
          twisty.classList.toggle("open");
        };
        row.append(twisty, el("span", {}, it.title || "(ohne Titel)"));
        row.onclick = () => target >= 0 && this.hooks.goToPage(target);
        li.append(row);
        if (sub) li.append(sub);
        ul.append(li);
      }
      return ul;
    };
    body.append(tree(this.hooks.session().structure.outline, 0));
  }

  private renderComments() {
    const body = this.body("comments");
    const s = this.hooks.session();
    const search = el("input", { type: "search", placeholder: "Kommentare durchsuchen", class: "side-search" }) as HTMLInputElement;
    search.value = this.filter;
    const list = el("div", { class: "cm-list" });
    const render = () => {
      list.replaceChildren();
      const q = this.filter.toLocaleLowerCase("de-DE");
      let count = 0;
      s.state.pages.forEach((ref, i) => {
        const annots = (s.state.annots[ref.id] ?? []).filter((a) => a.type !== "ocr");
        const shown = annots.filter((a) => {
          if (!q) return true;
          const t = `${TYPE_LABEL[a.type] ?? ""} ${a.author ?? ""} ${annotContents(a, s.state.scales[ref.id])}`.toLocaleLowerCase("de-DE");
          return t.includes(q);
        });
        if (!shown.length) return;
        list.append(el("div", { class: "cm-page" }, `Seite ${i + 1}`));
        for (const a of shown) {
          count++;
          const text = annotContents(a, s.state.scales[ref.id]) || (a.type === "textedit" ? a.text : "");
          const color = "color" in a ? a.color : "#555";
          const when = a.modified ?? a.created;
          const item = el(
            "button",
            { class: "cm" },
            el("span", { class: "cm-icon", style: `color:${color}` }, icon(TYPE_ICON[a.type] ?? "note", 16)),
            el(
              "span",
              { class: "cm-main" },
              el("span", { class: "cm-head" }, el("b", {}, TYPE_LABEL[a.type] ?? a.type), a.author ? ` · ${a.author}` : "", when ? ` · ${new Date(when).toLocaleDateString("de-DE")}` : ""),
              text ? el("span", { class: "cm-text" }, text) : "",
            ),
          );
          item.onclick = () => this.hooks.showAnnot(ref.id, a);
          list.append(item);
        }
      });
      if (!count) list.append(el("div", { class: "muted side-empty" }, q ? "Keine Treffer." : "Noch keine Kommentare oder Anmerkungen."));
    };
    search.oninput = () => {
      this.filter = search.value;
      render();
    };
    body.append(search, list);
    render();
  }

  private renderLayers() {
    const body = this.body("layers");
    const s = this.hooks.session();
    body.append(el("div", { class: "muted side-hint" }, "Ausgeblendete Ebenen werden auch nicht gedruckt. Die Datei behält ihre Voreinstellung."));
    for (const l of s.structure.layers) {
      const visible = !s.hiddenLayers.has(l.ref);
      const b = el("button", { class: "layer" + (visible ? "" : " off"), title: visible ? "Ausblenden" : "Einblenden" }, icon(visible ? "eye" : "eyeOff", 16), el("span", {}, l.name));
      // die Liste wird über das Ereignis „layers“ neu aufgebaut
      b.onclick = () => s.setLayerVisible(l.ref, !visible);
      body.append(b);
    }
  }

  private renderAttachments() {
    const body = this.body("attachments");
    const s = this.hooks.session();
    s.structure.attachments.forEach((a, i) => {
      const size = a.size > 1024 * 1024 ? `${(a.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(a.size / 1024))} KB`;
      const open = el("button", { class: "btn small" }, "Öffnen");
      open.onclick = () => this.hooks.openAttachment(i);
      const save = el("button", { class: "btn small" }, "Speichern …");
      save.onclick = () => this.hooks.saveAttachment(i);
      body.append(el("div", { class: "att" }, icon("paperclip", 16), el("div", { class: "att-main" }, el("b", {}, a.name), el("span", { class: "muted" }, [size, a.description].filter(Boolean).join(" · ")), el("div", { class: "row" }, open, save))));
    });
  }
}
