// „Datei“-Seite wie in Office: Informationen, Öffnen, Speichern, Exportieren,
// Drucken, Schließen, Einstellungen, Hilfe, Über

import { getVersion } from "@tauri-apps/api/app";
import type { Session } from "../core/session";
import type { DocMeta } from "../core/types";
import type { Protection } from "../core/engine";
import { settings, saveSettings } from "../core/settings";
import { baseName } from "../core/io";
import { el, modal, toast } from "../ui/dialog";
import { icon, type IconName } from "../ui/icons";
import { helpContent } from "./help";

export interface BackstageActions {
  open(path?: string): void;
  save(): void;
  saveAs(): void;
  exportFlat(): void;
  exportImages(): void;
  print(): void;
  close(): void;
  recent(): string[];
  checkUpdates(): void;
  openLog(): void;
}

export type BackstagePage = "info" | "open" | "export" | "settings" | "help" | "about";

let root: HTMLElement | null = null;

export function closeBackstage() {
  root?.remove();
  root = null;
  document.removeEventListener("keydown", onKey, true);
}

function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeBackstage();
  }
}

export function openBackstage(session: Session, a: BackstageActions, page: BackstagePage = session.isOpen ? "info" : "open") {
  closeBackstage();
  const content = el("div", { class: "bs-content" });
  const nav = el("nav", { class: "bs-nav" });
  const show = (p: BackstagePage) => {
    nav.querySelectorAll("button[data-page]").forEach((b) => b.classList.toggle("on", (b as HTMLElement).dataset.page === p));
    content.replaceChildren(render(p));
    content.scrollTop = 0;
  };
  const item = (label: string, ic: IconName, run: () => void, pageId?: BackstagePage, enabled = true) => {
    const b = el("button", pageId ? { "data-page": pageId } : {}, icon(ic, 18), el("span", {}, label));
    b.disabled = !enabled;
    b.onclick = run;
    nav.append(b);
  };
  const act = (f: () => void) => () => {
    closeBackstage();
    f();
  };
  const back = el("button", { class: "bs-back", title: "Zurück (Esc)" }, icon("arrowLeft", 22));
  back.onclick = closeBackstage;
  nav.append(back);
  const open = session.isOpen;
  item("Informationen", "info", () => show("info"), "info", open);
  item("Öffnen", "open", () => show("open"), "open");
  item("Speichern", "save", act(a.save), undefined, open && !session.readOnly);
  item("Speichern unter", "saveAs", act(a.saveAs), undefined, open && !session.readOnly);
  item("Exportieren", "download", () => show("export"), "export", open && !session.readOnly);
  item("Drucken", "print", act(a.print), undefined, open && session.mayPrint);
  item("Schließen", "close", act(a.close), undefined, open);
  nav.append(el("div", { class: "spacer" }));
  item("Einstellungen", "settings", () => show("settings"), "settings");
  item("Hilfe", "help", () => show("help"), "help");
  item("Über", "about", () => show("about"), "about");

  function render(p: BackstagePage): HTMLElement {
    switch (p) {
      case "info":
        return infoPage(session);
      case "open":
        return openPage(a, closeBackstage);
      case "export":
        return exportPage(a, closeBackstage);
      case "settings":
        return settingsPage();
      case "help":
        return el("div", {}, el("h1", {}, "Hilfe"), helpContent());
      case "about":
        return aboutPage(a);
    }
  }

  root = el("div", { class: "backstage" }, nav, content);
  document.body.append(root);
  document.addEventListener("keydown", onKey, true);
  show(page);
}

// ---------- Informationen ----------
function fmtSize(n: number) {
  if (!n) return "";
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB` : `${Math.round(n / 1024)} KB`;
}

function infoPage(session: Session): HTMLElement {
  const m = session.fileMeta;
  const meta: DocMeta = { title: m.title, author: m.author, subject: m.subject, keywords: m.keywords, ...session.state.meta };
  const field = (label: string, key: keyof DocMeta) => {
    const input = el("input", { type: "text", value: meta[key] ?? "", placeholder: "—" }) as HTMLInputElement;
    input.disabled = session.readOnly;
    input.onchange = () => session.update((s) => ({ ...s, meta: { ...s.meta, [key]: input.value } }));
    return el("label", { class: "bs-prop" }, el("span", {}, label), input);
  };
  const row = (label: string, value: string) => (value ? el("div", { class: "bs-row" }, el("span", {}, label), el("span", {}, value)) : el("span"));
  const annCount = Object.values(session.state.annots).reduce((n, l) => n + l.filter((a) => a.type !== "ocr").length, 0);
  const prot = session.readOnly
    ? "Vom Ersteller gegen Änderungen geschützt – nur Ansehen" + (session.mayPrint ? " und Drucken" : "")
    : session.protection
      ? session.protection.user
        ? "Kennwort zum Öffnen (AES-256)"
        : "Rechte eingeschränkt (AES-256)"
      : "Kein Schutz";
  const protBtn = el("button", { class: "btn" }, icon("lock", 16), " Kennwortschutz …");
  protBtn.disabled = session.readOnly;
  protBtn.onclick = async () => {
    const p = await protectionDialog(session.protection);
    if (p === undefined) return;
    session.setProtection(p);
    toast(p ? "Kennwortschutz wird beim Speichern angewendet" : "Schutz wird beim Speichern entfernt");
    statusText.textContent = p ? (p.user ? "Kennwort zum Öffnen (AES-256)" : "Rechte eingeschränkt (AES-256)") + " – beim nächsten Speichern" : "Kein Schutz (beim nächsten Speichern)";
  };
  const statusText = el("span", {}, prot);
  return el(
    "div",
    {},
    el("h1", {}, "Informationen"),
    el("div", { class: "bs-file" }, icon("fitPage", 28), el("div", {}, el("div", { class: "bs-name" }, session.name), el("div", { class: "muted" }, session.path ?? "noch nicht gespeichert"))),
    el("div", { class: "bs-card" }, el("h2", {}, "Schutz"), el("div", { class: "bs-row" }, el("span", {}, "Status"), statusText), protBtn),
    el("div", { class: "bs-card" }, el("h2", {}, "Eigenschaften"), field("Titel", "title"), field("Autor", "author"), field("Betreff", "subject"), field("Stichwörter", "keywords")),
    el(
      "div",
      { class: "bs-card" },
      el("h2", {}, "Datei"),
      row("Seiten", String(session.state.pages.length)),
      row("Dateigröße", fmtSize(Number(m.size ?? 0))),
      row("PDF-Version", m.version ?? ""),
      row("Erstellt", m.created ?? ""),
      row("Geändert", m.modified ?? ""),
      row("Erstellt mit", m.creator ?? ""),
      row("PDF-Erzeuger", m.producer ?? ""),
      row("Anmerkungen", String(annCount)),
      row("Formularfelder", session.formWidgets.length ? String(new Set(session.formWidgets.map((w) => w.name)).size) : ""),
    ),
  );
}

/** Kennwortschutz festlegen. undefined = abgebrochen, null = Schutz entfernen */
export async function protectionDialog(cur: Protection | null): Promise<Protection | null | undefined> {
  const mode = (v: string, label: string, checked: boolean) => {
    const r = el("input", { type: "radio", name: "pmode", value: v }) as HTMLInputElement;
    r.checked = checked;
    return el("label", { class: "opt" }, r, " ", label);
  };
  const pw1 = el("input", { type: "password", autocomplete: "new-password" }) as HTMLInputElement;
  const pw2 = el("input", { type: "password", autocomplete: "new-password" }) as HTMLInputElement;
  const owner = el("input", { type: "password", autocomplete: "new-password", placeholder: "optional" }) as HTMLInputElement;
  pw1.value = pw2.value = cur?.user ?? "";
  owner.value = cur?.owner ?? "";
  const chk = (label: string, on: boolean) => {
    const c = el("input", { type: "checkbox" }) as HTMLInputElement;
    c.checked = on;
    return { c, el: el("label", { class: "opt" }, c, " ", label) };
  };
  const print = chk("Drucken", cur?.print ?? true);
  const copy = chk("Text und Bilder kopieren", cur?.copy ?? true);
  const edit = chk("Ändern, Kommentieren, Formulare ausfüllen", cur?.edit ?? true);
  const err = el("div", { class: "print-error" });
  const body = el(
    "div",
    { class: "prot" },
    mode("none", "Kein Schutz", !cur),
    mode("pw", "Schützen (Verschlüsselung AES-256)", !!cur),
    el("label", { class: "field" }, el("span", {}, "Kennwort zum Öffnen (leer = ohne Kennwort öffnen, nur Rechte einschränken)"), pw1),
    el("label", { class: "field" }, el("span", {}, "Kennwort wiederholen"), pw2),
    el("div", { class: "muted" }, "Erlaubt ohne Rechte-Kennwort:"),
    print.el,
    copy.el,
    edit.el,
    el("label", { class: "field" }, el("span", {}, "Kennwort für Rechte-Änderungen"), owner),
    el("p", { class: "muted" }, "Wichtig: Ein vergessenes Kennwort lässt sich nicht wiederherstellen."),
    err,
  );
  const isNone = () => (body.querySelector('input[name="pmode"]:checked') as HTMLInputElement).value === "none";
  for (const inp of [pw1, pw2, owner]) inp.addEventListener("input", () => ((body.querySelector('input[value="pw"]') as HTMLInputElement).checked = true));
  const ok = await modal({
    title: "Kennwortschutz",
    body,
    buttons: [
      { label: "Abbrechen", value: false },
      { label: "Übernehmen", value: true, primary: true },
    ],
    cancelValue: false,
    validate: () => {
      if (isNone()) return true;
      if (pw1.value !== pw2.value) {
        err.textContent = "Die Kennwörter stimmen nicht überein.";
        return false;
      }
      if (!pw1.value && !owner.value && print.c.checked && copy.c.checked && edit.c.checked) {
        err.textContent = "Bitte ein Kennwort eingeben oder Rechte einschränken.";
        return false;
      }
      return true;
    },
  });
  if (!ok) return undefined;
  if (isNone()) return null;
  return { user: pw1.value, owner: owner.value, print: print.c.checked, copy: copy.c.checked, edit: edit.c.checked };
}

// ---------- Öffnen ----------
function openPage(a: BackstageActions, done: () => void): HTMLElement {
  const browse = el("button", { class: "bs-tile" }, icon("folderOpen", 30), el("span", {}, "Durchsuchen …"));
  browse.onclick = () => {
    done();
    a.open();
  };
  const list = el("div", { class: "recent" });
  const rec = a.recent();
  list.append(el("div", { class: "recent-title" }, rec.length ? "Zuletzt geöffnet" : "Noch keine zuletzt geöffneten Dateien"));
  for (const p of rec) {
    const b = el("button", { class: "recent-item", title: p }, icon("fitPage", 16), el("span", {}, baseName(p)), el("span", { class: "muted path" }, p));
    b.onclick = () => {
      done();
      a.open(p);
    };
    list.append(b);
  }
  return el("div", {}, el("h1", {}, "Öffnen"), el("div", { class: "bs-tiles" }, browse), list);
}

// ---------- Exportieren ----------
function exportPage(a: BackstageActions, done: () => void): HTMLElement {
  const tile = (ic: IconName, title: string, text: string, run: () => void) => {
    const b = el("button", { class: "bs-export" }, icon(ic, 28), el("div", {}, el("div", { class: "bs-name" }, title), el("div", { class: "muted" }, text)));
    b.onclick = () => {
      done();
      run();
    };
    return b;
  };
  return el(
    "div",
    {},
    el("h1", {}, "Exportieren"),
    tile("stamp", "PDF mit eingebrannten Anmerkungen", "Kommentare, Stempel, Messungen und Unterschriften fest in die Seiten übernehmen – sie lassen sich danach nicht mehr verschieben oder löschen. Gut zum Weitergeben.", a.exportFlat),
    tile("image", "Seiten als Bilder (PNG)", "Jede Seite als Bilddatei in einen Ordner, mit Anmerkungen, wählbare Auflösung.", a.exportImages),
  );
}

// ---------- Einstellungen ----------
function settingsPage(): HTMLElement {
  const s = settings();
  const input = (label: string, value: string, set: (v: string) => void, hint = "") => {
    const i = el("input", { type: "text", value }) as HTMLInputElement;
    i.onchange = () => set(i.value.trim());
    return el("label", { class: "bs-prop" }, el("span", {}, label), el("div", {}, i, hint ? el("div", { class: "muted small" }, hint) : ""));
  };
  const select = (label: string, value: string, opts: [string, string][], set: (v: string) => void) => {
    const sel = el("select", {}) as HTMLSelectElement;
    for (const [v, l] of opts) sel.append(el("option", { value: v }, l));
    sel.value = value;
    sel.onchange = () => set(sel.value);
    return el("label", { class: "bs-prop" }, el("span", {}, label), sel);
  };
  const check = (label: string, value: boolean, set: (v: boolean) => void) => {
    const c = el("input", { type: "checkbox" }) as HTMLInputElement;
    c.checked = value;
    c.onchange = () => set(c.checked);
    return el("label", { class: "opt" }, c, " ", label);
  };
  // eigene Stempel
  const stampList = el("div", { class: "bs-stamps" });
  const renderStamps = () => {
    stampList.replaceChildren();
    for (const st of settings().stamps) {
      const del = el("button", { class: "icon-btn", title: "Entfernen" }, icon("trash", 16));
      del.onclick = () => {
        saveSettings({ stamps: settings().stamps.filter((x) => x !== st) });
        renderStamps();
      };
      stampList.append(el("div", { class: "bs-stamp" }, el("span", { class: "stamp-chip", style: `color:${st.color};border-color:${st.color}` }, st.text), del));
    }
    const text = el("input", { type: "text", placeholder: "Neuer Stempel, z. B. GENEHMIGT" }) as HTMLInputElement;
    const color = el("input", { type: "color", value: "#c92a2a" }) as HTMLInputElement;
    const add = el("button", { class: "btn small" }, "Hinzufügen");
    add.onclick = () => {
      const t = text.value.trim().toUpperCase();
      if (!t) return;
      saveSettings({ stamps: [...settings().stamps, { text: t, color: color.value }] });
      renderStamps();
    };
    stampList.append(el("div", { class: "row" }, text, color, add));
  };
  renderStamps();
  return el(
    "div",
    {},
    el("h1", {}, "Einstellungen"),
    el(
      "div",
      { class: "bs-card" },
      el("h2", {}, "Allgemein"),
      input("Ihr Name", s.name, (v) => saveSettings({ name: v }), "Erscheint als Verfasser bei Kommentaren, Stempeln und Unterschriften"),
      select("Zoom beim Öffnen", s.zoom, [["width", "Seitenbreite"], ["page", "Ganze Seite"], ["100", "100 % (Originalgröße)"]], (v) => saveSettings({ zoom: v as "width" })),
      select("Einheit beim Messen", s.unit, [["m", "Meter (m)"], ["cm", "Zentimeter (cm)"], ["mm", "Millimeter (mm)"]], (v) => saveSettings({ unit: v as "m" })),
    ),
    el("div", { class: "bs-card" }, el("h2", {}, "Stempel"), check("Datum unter Stempeln automatisch eintragen", s.stampDate, (v) => saveSettings({ stampDate: v })), el("div", { class: "muted" }, "Eigene Stempel (erscheinen in der Stempel-Auswahl):"), stampList),
    el(
      "div",
      { class: "bs-card" },
      el("h2", {}, "Sicherheit und Updates"),
      select("Automatische Sicherung", String(s.autosave), [["0", "aus"], ["1", "jede Minute"], ["2", "alle 2 Minuten"], ["5", "alle 5 Minuten"], ["10", "alle 10 Minuten"]], (v) => saveSettings({ autosave: Number(v) })),
      check("Beim Start nach Updates suchen", s.autoUpdate, (v) => saveSettings({ autoUpdate: v })),
    ),
    el(
      "div",
      { class: "bs-card" },
      el("h2", {}, "Standardprogramm"),
      el("p", { class: "muted" }, "Damit PDFs per Doppelklick im Bauportal PDF-Editor öffnen: in Windows unter Einstellungen → Apps → Standard-Apps bei „.pdf“ den Bauportal PDF-Editor wählen. Der Installer bietet das ebenfalls an."),
    ),
  );
}

// ---------- Über ----------
function aboutPage(a: BackstageActions): HTMLElement {
  const ver = el("span", {}, "…");
  void getVersion().then((v) => (ver.textContent = v)).catch(() => (ver.textContent = "?"));
  const upd = el("button", { class: "btn" }, icon("refresh", 16), " Nach Updates suchen");
  upd.onclick = () => a.checkUpdates();
  const log = el("button", { class: "btn" }, icon("fileText", 16), " Fehlerprotokoll öffnen");
  log.onclick = () => a.openLog();
  const lic = (name: string, l: string) => el("div", { class: "bs-row" }, el("span", {}, name), el("span", {}, l));
  return el(
    "div",
    {},
    el("h1", {}, "Über Bauportal PDF-Editor"),
    el("div", { class: "bs-card" }, el("div", { class: "bs-row" }, el("span", {}, "Version"), ver), el("div", { class: "row" }, upd, log)),
    el(
      "div",
      { class: "bs-card" },
      el("h2", {}, "Verwendete Bausteine"),
      lic("PDFium (Google)", "BSD-3-Clause"),
      lic("pdf-lib", "MIT"),
      lic("lopdf", "MIT"),
      lic("Tesseract OCR / tesseract.js", "Apache-2.0"),
      lic("Tauri", "MIT / Apache-2.0"),
      lic("Tabler Icons", "MIT"),
    ),
  );
}
