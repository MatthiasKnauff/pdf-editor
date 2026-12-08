// Ein Kontextmenü-Baustein für alle Rechtsklick-Menüs

import { el } from "./dialog";
import { icon, type IconName } from "./icons";

/** weg: kleines ✕ am Ende der Zeile (z. B. einen gemerkten Eintrag vergessen) – schließt das Menü nicht */
export type MenuItem = { label: string; icon?: IconName; run: () => void; disabled?: boolean; danger?: boolean; hint?: string; weg?: () => void } | "-";

export function showMenu(items: MenuItem[], x: number, y: number) {
  document.querySelector(".ctx")?.remove();
  const menu = el("div", { class: "ctx", role: "menu" });
  for (const it of items) {
    if (it === "-") {
      menu.append(el("div", { class: "ctx-sep" }));
      continue;
    }
    const b = el("button", { role: "menuitem", class: it.danger ? "danger" : "" }, it.icon ? icon(it.icon, 16) : el("span", { class: "ctx-noicon" }), el("span", {}, it.label), it.hint ? el("kbd", {}, it.hint) : "");
    b.disabled = !!it.disabled;
    b.onclick = () => {
      close();
      it.run();
    };
    if (it.weg) {
      const weg = it.weg;
      const x = el("span", { class: "ctx-weg", role: "button", title: "Entfernen" }, "✕");
      x.onclick = (e) => {
        e.stopPropagation();
        weg();
        b.remove();
      };
      b.append(x);
    }
    menu.append(b);
  }
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  if (r.bottom > window.innerHeight) menu.style.top = `${Math.max(4, window.innerHeight - r.height - 4)}px`;
  if (r.right > window.innerWidth) menu.style.left = `${Math.max(4, window.innerWidth - r.width - 4)}px`;
  const onDown = (e: Event) => !menu.contains(e.target as Node) && close();
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  function close() {
    menu.remove();
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
  }
  setTimeout(() => {
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
  }, 0);
}
