// Menüband mit Registern wie in Office

import { icon, type IconName } from "./icons";
import { el } from "./dialog";

export interface RibbonButton {
  id: string;
  label: string;
  icon: IconName;
  title?: string;
  /** große Schaltfläche (Symbol oben, Text unten) */
  big?: boolean;
  run: () => void;
}

export type RibbonItem = RibbonButton | { custom: HTMLElement };

export interface RibbonGroup {
  label: string;
  items: RibbonItem[];
}

export interface RibbonTab {
  id: string;
  label: string;
  groups: RibbonGroup[];
}

export class Ribbon {
  readonly el: HTMLElement;
  /** je Funktion alle Knöpfe – dieselbe Funktion darf in mehreren Registern stehen */
  private buttons = new Map<string, HTMLButtonElement[]>();
  private tabButtons = new Map<string, HTMLButtonElement>();
  private panels = new Map<string, HTMLElement>();
  active = "";

  constructor(tabs: RibbonTab[], fileMenu?: () => void) {
    const tabRow = el("div", { class: "ribbon-tabs", role: "tablist" });
    if (fileMenu) {
      // „Datei“ öffnet wie in Office eine eigene Seite statt eines Bandes
      const fb = el("button", { class: "ribbon-file", title: "Datei: Öffnen, Speichern, Exportieren, Einstellungen, Hilfe" }, "Datei");
      fb.addEventListener("click", fileMenu);
      tabRow.append(fb);
    }
    const body = el("div", { class: "ribbon-body" });
    for (const tab of tabs) {
      const tb = el("button", { class: "ribbon-tab", role: "tab" }, tab.label);
      tb.addEventListener("click", () => this.show(tab.id));
      tabRow.append(tb);
      this.tabButtons.set(tab.id, tb);
      const panel = el("div", { class: "ribbon-panel", role: "tabpanel" });
      for (const g of tab.groups) {
        const items = el("div", { class: "group-items" });
        for (const it of g.items) {
          if ("custom" in it) {
            items.append(it.custom);
            continue;
          }
          const b = el("button", { class: it.big ? "rb big" : "rb", title: it.title ?? it.label, "data-id": it.id });
          b.append(icon(it.icon, it.big ? 22 : 18), el("span", {}, it.label));
          b.addEventListener("click", () => it.run());
          this.buttons.set(it.id, [...(this.buttons.get(it.id) ?? []), b]);
          items.append(b);
        }
        // zugeklappt (Fenster zu schmal): ein Knopf mit dem Namen des Blocks, der seine Knöpfe darunter aufklappt
        const erstes = g.items.find((x): x is RibbonButton => !("custom" in x));
        const zu = el("button", { class: "rb big group-zu", title: g.label });
        zu.append(icon(erstes?.icon ?? "down", 22), el("span", {}, g.label), icon("down", 12));
        const grp = el("div", { class: "group" }, items, el("div", { class: "group-label" }, g.label), zu);
        zu.addEventListener("click", () => this.aufklappen(grp, items, zu));
        panel.append(grp);
      }
      body.append(panel);
      this.panels.set(tab.id, panel);
    }
    this.el = el("div", { class: "ribbon" }, tabRow, body);
    new ResizeObserver(() => this.einpassen()).observe(body);
    this.show(tabs[0].id);
  }

  show(id: string) {
    this.active = id;
    for (const [k, b] of this.tabButtons) b.classList.toggle("active", k === id);
    for (const [k, p] of this.panels) p.classList.toggle("active", k === id);
    this.einpassen();
  }

  /** Passt das Band nicht ins Fenster, klappen die Blöcke von rechts her einzeln zu (wie in Office) – erst alle auf, dann messen. */
  private einpassen() {
    const p = this.panels.get(this.active);
    if (!p) return;
    const G = [...p.querySelectorAll<HTMLElement>(":scope > .group")];
    for (const g of G) g.classList.remove("zu");
    for (let i = G.length - 1; i >= 0 && p.scrollWidth > p.clientWidth; i--) if (!G[i].hidden) G[i].classList.add("zu");
  }

  /** Knöpfe eines zugeklappten Blocks unter seinem Knopf zeigen; die Knöpfe selbst wandern hinein und danach zurück (Zustand bleibt) */
  private aufklappen(grp: HTMLElement, items: HTMLElement, zu: HTMLElement) {
    document.querySelector(".ribbon-auf")?.dispatchEvent(new Event("zu"));
    const box = el("div", { class: "ribbon-auf" }, items);
    document.body.append(box);
    const r = zu.getBoundingClientRect();
    box.style.top = `${r.bottom + 2}px`;
    box.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - box.offsetWidth - 4))}px`;
    zu.classList.add("on");
    const schliessen = () => {
      grp.insertBefore(items, grp.firstChild);
      box.remove();
      zu.classList.remove("on");
      document.removeEventListener("pointerdown", aussen, true);
      document.removeEventListener("keydown", taste, true);
    };
    const aussen = (e: Event) => { if (!box.contains(e.target as Node) && !zu.contains(e.target as Node)) schliessen(); };
    const taste = (e: KeyboardEvent) => { if (e.key === "Escape") schliessen(); };
    box.addEventListener("zu", schliessen);
    box.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest(".rb")) schliessen(); });   // ein Befehl gewählt
    setTimeout(() => { document.addEventListener("pointerdown", aussen, true); document.addEventListener("keydown", taste, true); }, 0);
  }

  /** Reiter ein-/ausblenden (z. B. „Office“ nur mit Bauportal-Verbindung); der vordere Reiter bleibt, wer ihn ausblendet, wählt einen neuen */
  reiterSichtbar(id: string, on: boolean) {
    const b = this.tabButtons.get(id);
    if (b) b.hidden = !on;
  }

  setActive(id: string, on: boolean) {
    for (const b of this.buttons.get(id) ?? []) b.classList.toggle("on", on);
  }

  /** Knopf ein-/ausblenden; eine Gruppe ohne sichtbare Knöpfe verschwindet mit */
  setVisible(id: string, on: boolean) {
    for (const b of this.buttons.get(id) ?? []) {
      b.hidden = !on;
      const g = b.closest<HTMLElement>(".group");
      if (g) g.hidden = ![...g.querySelectorAll<HTMLButtonElement>(".rb:not(.group-zu)")].some((x) => !x.hidden);
    }
    this.einpassen();
  }

  setEnabled(id: string, on: boolean) {
    for (const b of this.buttons.get(id) ?? []) b.disabled = !on;
  }
}
