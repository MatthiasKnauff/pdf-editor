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
        panel.append(el("div", { class: "group" }, items, el("div", { class: "group-label" }, g.label)));
      }
      body.append(panel);
      this.panels.set(tab.id, panel);
    }
    this.el = el("div", { class: "ribbon" }, tabRow, body);
    this.show(tabs[0].id);
  }

  show(id: string) {
    this.active = id;
    for (const [k, b] of this.tabButtons) b.classList.toggle("active", k === id);
    for (const [k, p] of this.panels) p.classList.toggle("active", k === id);
  }

  setActive(id: string, on: boolean) {
    for (const b of this.buttons.get(id) ?? []) b.classList.toggle("on", on);
  }

  /** Knopf ein-/ausblenden; eine Gruppe ohne sichtbare Knöpfe verschwindet mit */
  setVisible(id: string, on: boolean) {
    for (const b of this.buttons.get(id) ?? []) {
      b.hidden = !on;
      const g = b.closest<HTMLElement>(".group");
      if (g) g.hidden = ![...g.querySelectorAll<HTMLButtonElement>(".rb")].some((x) => !x.hidden);
    }
  }

  setEnabled(id: string, on: boolean) {
    for (const b of this.buttons.get(id) ?? []) b.disabled = !on;
  }
}
