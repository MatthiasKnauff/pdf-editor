import "./styles.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Session } from "./core/session";
import { exportPdf, ExportError } from "./core/exporter";
import { PasswordRequired, closePdf, openPdf, protectPdf, renderTile } from "./core/engine";
import { PageViewport } from "./core/viewport";
import { initName, onSettings, settings } from "./core/settings";
import { openBackstage, type BackstagePage } from "./features/backstage";
import type { Annot, DocState, PageRef, Rect } from "./core/types";
import { showMenu } from "./ui/menu";
import { Sidebar } from "./view/sidebar";
import { checkForUpdates as checkUpdates } from "./features/updates";
import { PortalSync, isPortalLink, loadPlan } from "./features/bauportal";
import { RundePanel } from "./features/runde";
import { OfficeReiter } from "./features/officeTab";
import { officeNeu } from "./features/officeNeu";
import { PortalPanel, planPdf, serverSchild, projekte, teilen, type Projekt } from "./features/portalPanel";
import { waehleQuellen } from "./features/quelle";
import { askRestore, backup, discardBackup, findBackups, loadBackup } from "./features/recovery";
import { tempDir } from "@tauri-apps/api/path";
import { openPath } from "@tauri-apps/plugin-opener";
import { SCALE_PRESETS, annotBounds, moveAnnot, normRect, scaleFromRatio, uid } from "./core/geometry";
import { baseName, joinPath, pickFolder, pickPdfs, pickSavePath, pickSavePathAny, readFile, startupFiles, writeFile } from "./core/io";
import { Viewer } from "./view/viewer";
import { COMMENT_TOOLS, Tools, TOOL_HINTS, colorKeyOf, isTyping, type ToolId } from "./view/tools";
import { PAGES_TYPE, Thumbnails } from "./view/thumbnails";
import { setShowFormFields, showFormFields } from "./view/formLayer";
import { Ribbon, type RibbonTab } from "./ui/ribbon";
import { icon } from "./ui/icons";
import { alertBox, choiceBox, confirmBox, el, modal, progress, promptBox, toast } from "./ui/dialog";
import { Search } from "./features/search";
import { chooseImage, chooseSignature } from "./features/signature";
import { runOcr, ocrBereich, wortBerichtigen, textKopieren, textSpeichern, hatOcr, type OcrHooks } from "./features/ocr";
import { stufe as ocrStufe } from "./features/woerter";
import { comparePlans } from "./features/compare";
import { printDocument } from "./features/print";
import { zweitfenster } from "./core/huelle";

const appWindow = getCurrentWindow();
const RECENT_KEY = "pdfeditor.recent";

// ---------- Grundgerüst ----------
const app = el("div", { class: "app" });
const main = el("div", { class: "main" });
const side = el("div", { class: "side" });
const center = el("div", { class: "center" });
const status = el("div", { class: "status" });
const welcome = el("div", { class: "welcome" });
const tabbar = el("div", { class: "doc-tabs", role: "tablist" });
// Word/Excel aus dem Bauportal als Reiter neben den PDFs (05.12.2026); vorn ein Office-Reiter → PDF-Ansicht und Menüband treten zurück
// Office-Reiter vorn: im Menüband nur „Office“; zurück zu einem PDF: der Reiter von vorher
let reiterVorher = "comment";
const officeVorn = (an: boolean) => {
  if (an === app.classList.contains("office-vorn")) return;
  app.classList.toggle("office-vorn", an);
  if (an) reiterVorher = ribbon.active;
  ribbon.show(an ? "office" : reiterVorher === "office" ? "comment" : reiterVorher);
  refreshUi();
};
const office = new OfficeReiter(center, () => {
  for (const d of docs) d.host.classList.toggle("hidden", !!office.aktiv || d !== cur);
  if (office.aktiv) huelleModus("neben" === huelle.modus ? "neben" : "aus");
  officeVorn(!!office.aktiv);
  renderTabs();
});

/** Stellschraube für eine Hülle um den Editor (Windows-App des Bauportals, 08.12.2026): Reiter vor den PDFs (z. B. „Bauportal“)
 *  und eine Fläche, auf die die Hülle ihr Fenster legt – statt der PDF-Ansicht („vorn“) oder links daneben („neben“).
 *  Der eigenständige Editor setzt nichts davon. */
export const huelle = {
  /** Reiter ganz links in der Reiterleiste, bei jedem Zeichnen neu geholt */
  reiter: [] as (() => HTMLElement)[],
  modus: "aus" as "aus" | "vorn" | "neben",
  flaeche: el("div", { class: "huelle-flaeche hidden" }),
  /** Name im Fenstertitel (die Hülle heißt anders, z. B. „Bauportal“) */
  name: "Bauportal PDF-Editor",
  /** nach jedem Wechsel des Modus (die Hülle legt ihr Fenster neu) */
  wechsel: [] as ((modus: "aus" | "vorn" | "neben") => void)[],
};
/** Breite der Hülle neben dem PDF ziehen (gemerkt als Anteil). Während des Ziehens liegt eine Decke über allem – so bleibt der Zeiger
 *  beim Programmfenster, und die Hülle legt ihre eigene Ansicht beiseite (sie sieht ein weiteres Element in <body>). */
const HUELLE_B = "pdfeditor.huelleBreite";
function huelleGriff(): HTMLElement {
  const setzen = (anteil: number) => app.style.setProperty("--huelle-b", `${Math.round(Math.min(0.85, Math.max(0.15, anteil)) * 1000) / 10}%`);
  const gemerkt = Number(localStorage.getItem(HUELLE_B));
  if (gemerkt > 0) setzen(gemerkt);
  const griff = el("div", { class: "huelle-griff", title: "Breite ziehen" });
  griff.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const decke = el("div", { class: "zieh-decke" });
    document.body.append(decke);
    const links = main.getBoundingClientRect().left, breite = main.getBoundingClientRect().width;
    let anteil = huelle.flaeche.getBoundingClientRect().width / breite;
    decke.addEventListener("pointermove", (m) => setzen((anteil = (m.clientX - links) / breite)));
    decke.addEventListener("pointerup", () => {
      decke.remove();
      localStorage.setItem(HUELLE_B, String(Math.min(0.85, Math.max(0.15, anteil))));
    });
  });
  return griff;
}

export function huelleModus(m: "aus" | "vorn" | "neben") {
  if (m === huelle.modus) return;
  huelle.modus = m;
  huelle.flaeche.classList.toggle("hidden", m === "aus");
  app.classList.toggle("huelle-vorn", m === "vorn");
  app.classList.toggle("huelle-neben", m === "neben");
  if (m === "vorn") office.verbergen();
  for (const f of huelle.wechsel) f(m);
  renderTabs();
  updateTitle();
}
export { openPortal, openPaths, renderTabs };
export { huelleHaken } from "./core/huelle";
document.body.append(app);
const runde = new RundePanel();
const sidebar = new Sidebar({
  runde: () => runde.el,
  rundeDa: () => !!cur?.portal,
  rundeOffen: (an) => runde.offen(an),
  session: () => session,
  resized: () => docs.forEach((d) => d.thumbs?.resized()),
  portal: () => new PortalPanel((link) => openPortal(link), (projekt, pfad) => openOffice(projekt, pfad)).el,
  goToPage: (i) => viewer.goTo(i),
  showAnnot: (pageId, a) => {
    const i = session.state.pages.findIndex((p) => p.id === pageId);
    const b = annotBounds(a);
    viewer.goTo(i, b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : undefined);
    if (tools.tool !== "select") tools.setTool("select");
    tools.select(pageId, a.id);
  },
  saveAttachment: (i) => void saveAttachment(i),
  openAttachment: (i) => void openAttachment(i),
});
side.append(sidebar.el);

/** ein geöffnetes Dokument (Register) mit eigener Ansicht, Werkzeugen, Suche und Miniaturen */
interface Doc {
  /** fester Schlüssel für die automatische Sicherung */
  key: string;
  session: Session;
  viewer: Viewer;
  tools: Tools;
  search: Search;
  thumbs: Thumbnails;
  host: HTMLElement;
  /** Plan aus dem Bauportal: laufender Abgleich der Skizzen */
  portal?: PortalSync;
}

const docs: Doc[] = [];
// Kurzgriffe auf das aktive Register
let cur: Doc;
let session: Session;
let viewer: Viewer;
let tools: Tools;
let search: Search;
let thumbs: Thumbnails;

function createDoc(): Doc {
  const host = el("div", { class: "doc-host" });
  center.append(host);
  const s = new Session();
  // Werkzeuge und Ansicht verweisen gegenseitig aufeinander: Objekt zuerst anlegen, dann füllen
  const doc = { key: uid("doc"), session: s, host } as unknown as Doc;
  const v = new Viewer(s, host, {
    overlay: (pageId) => ({
      selected: doc.tools?.selection?.pageId === pageId ? doc.tools.selection.id : null,
      draft: doc.tools?.draft?.pageId === pageId ? doc.tools.draft.annot : null,
      hidden: doc.tools?.draft?.pageId === pageId ? doc.tools.hiddenId : null,
      hits: doc.search?.hitsOf(pageId) ?? [],
      current: doc.search?.current()?.pageId === pageId ? doc.search.current()!.rect : null,
      ocr: doc.tools?.ocrSicht ? ocrStufe : null,
      mehr: doc.tools?.mehr?.pageId === pageId ? doc.tools.mehr.ids : [],
      weg: doc.tools?.radiert?.pageId === pageId ? doc.tools.radiert.ids : null,
      rahmen: doc.tools?.rahmen?.pageId === pageId ? doc.tools.rahmen.rect : null,
      versatz: doc.tools?.versatz?.pageId === pageId ? doc.tools.versatz : null,
    }),
    wantsText: () => doc.tools?.wantsText() ?? true,
    onPageChange: (i) => {
      doc.thumbs.markCurrent(i);
      if (doc === cur) updateStatus();
    },
    onZoom: () => doc === cur && updateStatus(),
  });
  doc.viewer = v;
  v.content.addEventListener("contextmenu", (e) => onPageContextMenu(e));
  doc.tools = new Tools(s, v, () => doc === cur && refreshUi());
  doc.tools.onOcrArea = (pv, rect) => void ocrBereich(s, pv.ref, rect, { zeigen: () => setOcrSicht(true, doc) });
  doc.tools.onOcrWord = (pv, i) => void wortBerichtigen(s, pv.ref.id, i);
  doc.search = new Search(s, v, () => v.redrawAnnots());
  host.append(doc.search.el);
  doc.thumbs = new Thumbnails(s, v, {
    move: (ids, to) => {
      // Seiten aus einem anderen Register: dorthin kopieren
      const from = docs.find((x) => x !== doc && x.session.state.pages.some((p) => ids.includes(p.id)));
      if (from) void copyPagesFrom(from, ids, to);
      else movePages(ids, to);
    },
    dropFiles: (files, to) => void insertFiles(files, to),
    contextMenu: (ids, x, y) => pageMenu(ids, x, y),
  });
  sidebar.pagesHost.append(doc.thumbs.el);

  let lastPages: PageRef[] = [];
  let lastForm: DocState["form"] = {};
  s.on((reason) => {
    const { viewer: dv, thumbs: dt, tools: dtools, search: ds } = doc;
    if (reason === "open") {
      lastPages = s.state.pages;
      lastForm = s.state.form;
      dv.clear();
      dv.rebuild();
      dt.selected.clear();
      dt.rebuild();
      requestAnimationFrame(() => {
        const z = settings().zoom;
        if (z === "page") dv.fitPage();
        else if (z === "100") dv.setZoom(96 / 72);
        else dv.fitWidth();
        dv.goTo(0);
      });
    } else if (reason === "edited") {
      dv.invalidateSource(s.lastEdited);
      dt.rebuild();
      if (ds.visible && ds.hits.length) void ds.run();
    } else if (reason === "state") {
      const st = s.state;
      if (st.pages !== lastPages) {
        lastPages = st.pages;
        dv.rebuild();
        dt.rebuild();
      }
      if (st.form !== lastForm) {
        lastForm = st.form;
        dv.refreshForms();
      }
      // Auswahl einer gelöschten Anmerkung aufheben
      if (dtools.selection && !dtools.selected()) dtools.selection = null;
      dv.redrawAnnots();
      if (ds.visible && ds.hits.length) void ds.run();
    }
    renderTabs();
    if (doc === cur) {
      refreshUi();
      // nur neu aufbauen, wenn sich der Inhalt der Seitenleiste ändern kann
      if (reason === "open" || reason === "state" || reason === "layers") sidebar.refresh();
    }
  });
  docs.push(doc);
  return doc;
}

function activate(doc: Doc) {
  if (cur && cur !== doc) cur.tools.commitEditor();
  cur = doc;
  office.verbergen();
  officeVorn(false);
  if (huelle.modus === "vorn") huelleModus("aus");
  ({ session, viewer, tools, search, thumbs } = doc);
  for (const d of docs) {
    d.host.classList.toggle("hidden", d !== doc);
    d.thumbs.el.classList.toggle("hidden", d !== doc);
  }
  viewer.schedule();
  thumbs.markCurrent(viewer.currentIndex);
  renderTabs();
  refreshUi();
  sidebar.refresh();
}

function renderTabs() {
  tabbar.replaceChildren(...huelle.reiter.map((f) => f()));
  for (const d of docs) {
    if (!d.session.isOpen && docs.length === 1) continue;
    const name = d.session.isOpen ? d.session.name : "Neu";
    const close = el("button", { class: "doc-tab-close", title: "Schließen (Strg+W)" }, icon("close", 14));
    const t = el("div", { class: "doc-tab" + (d === cur && !office.aktiv && huelle.modus !== "vorn" ? " active" : ""), role: "tab", title: d.portal ? d.portal.status.text : d.session.path ?? name }, el("span", { class: "dirty" }, d.session.dirty ? "•" : ""), d.portal ? icon("portal", 14) : "", el("span", { class: "doc-tab-name" }, name), close);
    if (d.portal && !d.portal.status.ok) t.classList.add("offline");
    t.addEventListener("click", () => activate(d));
    // Seiten auf ein Register ziehen: kurz darüber halten wechselt hin (Ablegen an einer Stelle der Seitenleiste), Loslassen hängt hinten an
    let hover = 0;
    t.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes(PAGES_TYPE) || !d.session.isOpen) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = d === cur ? "move" : "copy";
      if (!hover && d !== cur) hover = window.setTimeout(() => activate(d), 700);
    });
    t.addEventListener("dragleave", () => {
      clearTimeout(hover);
      hover = 0;
    });
    t.addEventListener("drop", (e) => {
      clearTimeout(hover);
      hover = 0;
      const raw = e.dataTransfer?.getData(PAGES_TYPE);
      if (!raw || d === cur) return;
      e.preventDefault();
      const ids = JSON.parse(raw) as string[];
      const from = cur;
      activate(d);
      void copyPagesFrom(from, ids, d.session.state.pages.length);
    });
    t.addEventListener("auxclick", (e) => e.button === 1 && void closeDoc(d));
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      void closeDoc(d);
    });
    tabbar.append(t);
  }
  tabbar.append(...office.reiter());
  if (tabbar.childElementCount) {
    const plus = el("button", { class: "doc-tab-new", title: "PDF öffnen (Strg+O)" }, icon("open", 16));
    plus.onclick = () => void openFile();
    tabbar.append(plus);
  }
  tabbar.classList.toggle("hidden", !tabbar.childElementCount);
}

/** Register schließen (mit Rückfrage bei ungespeicherten Änderungen) */
async function closeDoc(doc: Doc): Promise<boolean> {
  activate(doc);
  if (!(await confirmDiscard())) return false;
  void discardBackup(doc.key);
  await closePortal(doc);
  await doc.session.closeAll();
  const i = docs.indexOf(doc);
  if (docs.length === 1) {
    // letztes Register: leer lassen (Startseite)
    doc.viewer.clear();
    doc.thumbs.rebuild();
    doc.session.emit("open");
    activate(doc);
    renderWelcome();
    return true;
  }
  docs.splice(i, 1);
  doc.host.remove();
  doc.thumbs.el.remove();
  activate(docs[Math.min(i, docs.length - 1)]);
  return true;
}

/** Register für eine neue Datei: leeres aktuelles Register wiederverwenden */
function docForNewFile(): Doc {
  // auch das leere erste Register nach vorn holen – in der Hülle stand sonst das Bauportal weiter davor (08.12.2026)
  if (cur && !cur.session.isOpen) return activate(cur), cur;
  const d = createDoc();
  activate(d);
  return d;
}

// erstes Register sofort anlegen: Menüband und Eigenschaften lesen dessen Werkzeug-Einstellungen
{
  const first = createDoc();
  cur = first;
  ({ session, viewer, tools, search, thumbs } = first);
}

// ---------- Eigenschaften (Farbe, Strich, Schrift) ----------
const COLORS = ["#e03131", "#1971c2", "#2b8a3e", "#f08c00", "#7048e8", "#000000"];
const HIGHLIGHTS = ["#ffe066", "#8ce99a", "#74c0fc", "#ffa8a8"];

function colorPicker() {
  const box = el("div", { class: "props" });
  const swatches = el("div", { class: "swatches" });
  // gewählte Anmerkung vor Werkzeug: deren Farbe wird geändert
  const key = () => colorKeyOf(tools.selected()?.type ?? tools.tool);
  const render = () => {
    swatches.replaceChildren();
    const list = key() === "highlight" ? HIGHLIGHTS : COLORS;
    const cur = tools.props[key()];
    for (const c of list) {
      const b = el("button", { class: "swatch" + (c === cur ? " on" : ""), title: c, style: `background:${c}` });
      b.onclick = () => setColor(c);
      swatches.append(b);
    }
    const custom = el("input", { type: "color", value: cur, title: "Eigene Farbe" }) as HTMLInputElement;
    custom.onchange = () => setColor(custom.value);
    swatches.append(custom);
  };
  const setColor = (c: string) => {
    tools.props[key()] = c;
    tools.applyProps("color");
    render();
  };
  box.append(swatches);
  (box as any).render = render;
  render();
  return box;
}

function selectBox(label: string, options: [string, string][], get: () => string, set: (v: string) => void, title = label) {
  const s = el("select", { title }) as HTMLSelectElement;
  for (const [v, l] of options) s.append(el("option", { value: v }, l));
  s.value = get();
  s.onchange = () => set(s.value);
  (s as any).sync = () => (s.value = get());
  return el("label", { class: "mini" }, el("span", {}, label), s);
}

const colorBox = colorPicker();
const widthBox = selectBox("Stärke", [["0.5", "0,5 pt"], ["1", "1 pt"], ["1.5", "1,5 pt"], ["2", "2 pt"], ["3", "3 pt"], ["5", "5 pt"], ["8", "8 pt"]], () => String(tools.props.width), (v) => {
  tools.props.width = Number(v);
  tools.applyProps("width");
});
const fillBox = selectBox("Füllung", [["", "keine"], ["#ffffff", "weiß"], ["#fff3bf", "gelb"], ["#e7f5ff", "blau"], ["#ebfbee", "grün"]], () => tools.props.fill ?? "", (v) => {
  tools.props.fill = v || null;
  tools.applyProps("fill");
});
const sizeBox = selectBox("Größe", [6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72].map((n) => [String(n), `${n} pt`] as [string, string]), () => String(tools.props.fontSize), (v) => {
  tools.props.fontSize = Number(v);
  tools.applyProps("font");
});
const fontBox = selectBox("Schrift", [["sans", "Helvetica/Arial"], ["serif", "Times"], ["mono", "Courier"]], () => tools.props.font, (v) => {
  tools.props.font = v as "sans" | "serif" | "mono";
  tools.applyProps("font");
});

const STAMPS: [string, string][] = [
  ["GEPRÜFT", "#2b8a3e"], ["FREIGEGEBEN", "#2b8a3e"], ["ERLEDIGT", "#2b8a3e"], ["ENTWURF", "#1971c2"], ["VORABZUG", "#1971c2"],
  ["ZUR KENNTNIS", "#e67700"], ["ABGELEHNT", "#c92a2a"], ["KOPIE", "#495057"],
];
const allStamps = () => [...STAMPS, ...settings().stamps.map((x) => [x.text, x.color] as [string, string])];
const stampSel = el("select", { title: "Stempel" }) as HTMLSelectElement;
function fillStamps() {
  stampSel.replaceChildren();
  for (const [t] of allStamps()) stampSel.append(el("option", { value: t }, t));
  stampSel.append(el("option", { value: "*" }, "Eigener Text …"));
  stampSel.value = allStamps().some(([t]) => t === tools.props.stamp.text) ? tools.props.stamp.text : "*";
}
fillStamps();
onSettings(() => (fillStamps(), refreshUi()));
stampSel.onchange = async () => {
  const v = stampSel.value;
  if (v === "*") {
    const t = await promptBox("Eigener Stempel", "Stempeltext (für dauerhafte eigene Stempel: Datei → Einstellungen)", tools.props.stamp.text);
    if (!t) return fillStamps();
    tools.props.stamp = { text: t.toUpperCase(), sub: "", color: "#c92a2a" };
  } else {
    tools.props.stamp = { text: v, sub: "", color: allStamps().find(([t]) => t === v)?.[1] ?? "#c92a2a" };
  }
  tools.saveProps();
  setTool("stamp");
};
const stampBox = el("label", { class: "mini" }, el("span", {}, "Stempel"), stampSel);

const scaleSel = el("select", { title: "Maßstab der aktuellen Seite" }) as HTMLSelectElement;
scaleSel.append(el("option", { value: "" }, "ohne"));
for (const d of SCALE_PRESETS) scaleSel.append(el("option", { value: String(d) }, `1:${d}`));
scaleSel.append(el("option", { value: "cal" }, "kalibriert"));
scaleSel.onchange = async () => {
  const v = scaleSel.value;
  if (v === "cal") return setTool("calibrate");
  const ref = currentRef();
  if (!ref) return;
  const all = session.state.pages.length > 1 && (await confirmBox("Maßstab", "Maßstab für alle Seiten übernehmen?", "Alle Seiten", "Nur diese Seite"));
  session.update((s) => {
    const scales = { ...s.scales };
    for (const r of all ? s.pages : [ref]) {
      if (v) scales[r.id] = scaleFromRatio(Number(v));
      else delete scales[r.id];
    }
    return { ...s, scales };
  });
};

// ---------- Menüband ----------
const T = (id: ToolId) => () => setTool(id);
// Vier Reiter (Wunsch 07.12.2026): PDF = das Dokument als Ganzes, Office = Word/Excel aus dem Bauportal, Bearbeiten = alles, was auf
// die Seite kommt (vorn beim Öffnen), Ansicht = nur anschauen. Jeder Befehl steht genau einmal.
const tabs: RibbonTab[] = [
  {
    id: "pdf",
    label: "PDF",
    groups: [
      { label: "Datei", items: [
        { id: "open", label: "Öffnen", icon: "open", big: true, title: "PDF öffnen (Strg+O)", run: () => void openFile() },
        { id: "save", label: "Speichern", icon: "save", big: true, title: "Speichern (Strg+S)", run: () => void save() },
        { id: "saveAs", label: "Speichern unter", icon: "saveAs", title: "Speichern unter (Strg+Umschalt+S)", run: () => void save(true) },
        { id: "print", label: "Drucken", icon: "print", title: "Drucken (Strg+P)", run: () => void doPrint() },
      ] },
      { label: "Bauportal", items: [
        { id: "invite", label: "Gemeinsam skizzieren", icon: "portal", big: true, title: "Kolleg:innen zum Mitskizzieren einladen – sie bekommen dieselbe Datei angezeigt (eigene Dateien werden dafür im Projekt geteilt)", run: () => void einladenAktuell() },
      ] },
      { label: "Seiten", items: [
        { id: "rotL", label: "Links drehen", icon: "rotateLeft", run: () => rotatePages(thumbs.selection(), -90) },
        { id: "rotR", label: "Rechts drehen", icon: "rotateRight", run: () => rotatePages(thumbs.selection(), 90) },
        { id: "del", label: "Löschen", icon: "trash", big: true, title: "Ausgewählte Seiten löschen", run: () => void deletePages(thumbs.selection()) },
        { id: "blank", label: "Leere Seite", icon: "blank", run: () => insertBlank() },
        { id: "insert", label: "PDF einfügen", icon: "insert", title: "Seiten aus einem PDF hinter der aktuellen Seite einfügen – aus einer Datei, einem anderen Register oder dem Bauportal", run: () => void insertFromDialog() },
      ] },
      { label: "Aufteilen", items: [
        { id: "extract", label: "Extrahieren", icon: "extract", big: true, title: "Ausgewählte Seiten als neue PDF speichern", run: () => void extractPages(thumbs.selection()) },
        { id: "split", label: "Teilen", icon: "split", big: true, title: "Dokument in mehrere PDFs aufteilen", run: () => void splitDocument() },
        { id: "merge", label: "Zusammenfügen", icon: "files", big: true, title: "Weitere PDFs hinten anhängen – aus Dateien, anderen Registern oder dem Bauportal", run: () => void insertFromDialog(true) },
      ] },
      { label: "Texterkennung", items: [
        { id: "ocr", label: "Text erkennen", icon: "ocr", big: true, title: "Gescannte Seiten lesen und durchsuchbar machen (OCR) – Seiten und Sprache wählbar", run: () => void runOcr(session, viewer.currentIndex, ocrHooks()) },
        { id: "ocrarea", label: "Bereich", icon: "rect", title: "Rahmen aufziehen: nur diesen Bereich erkennen und den Text kopieren", run: T("ocrarea") },
        { id: "ocrCopy", label: "Text kopieren", icon: "copy", title: "Erkannten Text der aktuellen Seite in die Zwischenablage", run: () => void textKopieren(session, currentRef()) },
        { id: "ocrTxt", label: "Als .txt", icon: "fileText", title: "Erkannten Text aller Seiten als Textdatei speichern", run: () => void textSpeichern(session) },
      ] },
      { label: "Formular", items: [
        { id: "formReset", label: "Zurücksetzen", icon: "reset", title: "Alle Formulareingaben verwerfen", run: () => void resetForm() },
      ] },
    ],
  },
  {
    id: "office",
    label: "Office",
    groups: [
      { label: "Neu", items: [
        { id: "officeNeu", label: "Neue Datei", icon: "fileText", big: true, title: "Dokument, Tabelle, Präsentation, Zeichnung oder aus einer Vorlage des Büros – im gewählten Projekt (Rechtsklick auf einen Ordner in der Bauportal-Leiste legt dort an)", run: () => void neueOfficeDatei() },
      ] },
      { label: "Öffnen", items: [
        { id: "officeAuf", label: "Aus dem Bauportal", icon: "portal", big: true, title: "Bauportal-Leiste mit „Alle Dateien“ zeigen – Doppelklick auf Word, Excel & Co. öffnet sie hier", run: () => zeigePortalDateien() },
      ] },
      { label: "Ansicht", items: [
        { id: "officeGroesse", label: "Größe 90 %", icon: "zoomOut", big: true, title: "Größe der Office-Oberfläche – wie die Zoomstufe des Browsers (gemerkt auf diesem Gerät)", run: () => { office.groesseUmschalten(); refreshUi(); } },
      ] },
    ],
  },
  {
    id: "comment",
    label: "Bearbeiten",
    groups: [
      { label: "Rückgängig", items: [
        { id: "undo", label: "Rückgängig", icon: "undo", title: "Rückgängig (Strg+Z)", run: () => session.undo() },
        { id: "redo", label: "Wiederholen", icon: "redo", title: "Wiederholen (Strg+Y)", run: () => session.redo() },
      ] },
      { label: "Auswahl", items: [
        { id: "select", label: "Auswählen", icon: "select", big: true, title: "Abgelegte Objekte anklicken, verschieben, löschen (V)", run: T("select") },
        { id: "hand", label: "Verschieben", icon: "hand", title: "Ansicht verschieben (H oder Leertaste)", run: T("hand") },
      ] },
      { label: "Text", items: [
        { id: "textedit", label: "Text ändern", icon: "textEdit", big: true, title: "Vorhandenen Text ändern (E)", run: T("textedit") },
        { id: "text", label: "Textfeld", icon: "text", title: "Text schreiben (T)", run: T("text") },
        { id: "note", label: "Kommentar", icon: "note", title: "Kommentar (Notiz) setzen", run: T("note") },
        { id: "highlight", label: "Markieren", icon: "highlight", title: "Textmarker", run: T("highlight") },
      ] },
      { label: "Zeichnen", items: [
        { id: "ink", label: "Freihand", icon: "ink", run: T("ink") },
        { id: "line", label: "Linie", icon: "line", run: T("line") },
        { id: "arrow", label: "Pfeil", icon: "arrow", run: T("arrow") },
        { id: "rect", label: "Rechteck", icon: "rect", run: T("rect") },
        { id: "ellipse", label: "Ellipse", icon: "ellipse", run: T("ellipse") },
        { id: "marker", label: "Marker", icon: "marker", run: T("marker") },
        { id: "cloud", label: "Wolke", icon: "cloud", title: "Änderungswolke", run: T("cloud") },
        { id: "check", label: "Haken", icon: "check", run: T("check") },
        { id: "cross", label: "Kreuz", icon: "cross", run: T("cross") },
        { id: "radierer", label: "Radiergummi", icon: "reset", title: "Anmerkungen wegradieren – darüberziehen oder anklicken", run: T("radierer") },
      ] },
      { label: "Eigenschaften", items: [{ custom: colorBox }, { custom: el("div", { class: "prop-col" }, widthBox, fillBox) }, { custom: el("div", { class: "prop-col" }, sizeBox, fontBox) }] },
      { label: "Einfügen", items: [
        { id: "stamp", label: "Stempel", icon: "stamp", big: true, run: T("stamp") },
        { custom: stampBox },
        { id: "signature", label: "Unterschrift", icon: "signature", big: true, run: () => void startSignature() },
        { id: "image", label: "Bild", icon: "image", run: () => void startImage() },
      ] },
      { label: "Messen", items: [
        { custom: el("label", { class: "mini wide" }, el("span", {}, "Maßstab der Seite"), scaleSel) },
        { id: "calibrate", label: "Kalibrieren", icon: "calibrate", title: "Maßstab über eine bekannte Strecke bestimmen", run: T("calibrate") },
        { id: "measure", label: "Länge", icon: "measure", big: true, run: T("measure") },
        { id: "area", label: "Fläche", icon: "area", big: true, run: T("area") },
      ] },
    ],
  },
  {
    id: "view",
    label: "Ansicht",
    groups: [
      { label: "Zoom", items: [
        { id: "zoomOut", label: "Kleiner", icon: "zoomOut", title: "Verkleinern (Strg+−)", run: () => zoomStep(-1) },
        { id: "zoomIn", label: "Größer", icon: "zoomIn", title: "Vergrößern (Strg++)", run: () => zoomStep(1) },
        { id: "fitWidth", label: "Seitenbreite", icon: "fitWidth", run: () => viewer.fitWidth() },
        { id: "fitPage", label: "Ganze Seite", icon: "fitPage", title: "Ganze Seite (Strg+0)", run: () => viewer.fitPage() },
      ] },
      { label: "Suchen", items: [
        { id: "search", label: "Suchen", icon: "search", big: true, title: "Im Text suchen (Strg+F)", run: () => search.show() },
      ] },
      { label: "Vergleichen", items: [
        { id: "compare", label: "Planvergleich", icon: "compare", big: true, title: "Aktuelle Seite mit einem anderen Planstand vergleichen – aus einem geöffneten Register, dem Bauportal oder einer Datei", run: () => void comparePlans(session, viewer.currentIndex, otherTabs(), insertCompareImage) },
      ] },
      { label: "Einblenden", items: [
        { id: "ocrView", label: "Erkannter Text", icon: "eye", title: "Plan blass, erkannter Text darüber – unsichere Wörter orange, sehr unsichere rot; Klick auf ein Wort berichtigt es", run: () => setOcrSicht(!tools.ocrSicht) },
        { id: "formHl", label: "Formularfelder", icon: "forms", title: "Felder eines Formulars hervorheben", run: () => { setShowFormFields(!showFormFields); viewer.refreshForms(); refreshUi(); } },
      ] },
    ],
  },
];
const ribbon = new Ribbon(tabs, () => showBackstage());
ribbon.show("comment");   // beim Öffnen vorn: Bearbeiten

app.append(ribbon.el, tabbar, main, status);
main.append(huelle.flaeche, huelleGriff(), side, center);
center.append(welcome);

// ---------- Statusleiste ----------
const pageInput = el("input", { class: "page-input", type: "text", title: "Seite" }) as HTMLInputElement;
const pageCount = el("span", {});
const sizeInfo = el("span", { class: "muted" });
const scaleInfo = el("span", { class: "muted" });
const portalInfo = el("span", { class: "portal-info" });
const serverInfo = el("span", { class: "server-info" });   // mit welchem Bauportal verbunden (Wunsch 05.12.2026)
const hint = el("span", { class: "hint" });
const zoomLabel = el("button", { class: "zoom-label", title: "Zoom: auf 100 % (Originalgröße)" }, "100 %");
const zoomSlider = el("input", { type: "range", min: "0", max: "1000", class: "zoom-slider", title: "Zoom" }) as HTMLInputElement;
status.append(el("span", {}, "Seite "), pageInput, pageCount, sizeInfo, scaleInfo, portalInfo, hint, el("span", { class: "spacer" }), serverInfo, zoomLabel, zoomSlider);
pageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const n = parseInt(pageInput.value, 10);
    if (n >= 1 && n <= session.state.pages.length) viewer.goTo(n - 1);
    pageInput.blur();
  }
  e.stopPropagation();
});
const PX_PER_PT_100 = 96 / 72; // 100 % = Originalgröße
const sliderToScale = (v: number) => 0.1 * Math.pow(80, v / 1000) * PX_PER_PT_100;
const scaleToSlider = (s: number) => (1000 * Math.log(s / PX_PER_PT_100 / 0.1)) / Math.log(80);
zoomSlider.oninput = () => viewer.setZoom(sliderToScale(Number(zoomSlider.value)));
zoomLabel.onclick = () => viewer.setZoom(PX_PER_PT_100);

function paperName(wmm: number, hmm: number) {
  const [a, b] = [Math.min(wmm, hmm), Math.max(wmm, hmm)];
  const sizes: [string, number, number][] = [["A5", 148, 210], ["A4", 210, 297], ["A3", 297, 420], ["A2", 420, 594], ["A1", 594, 841], ["A0", 841, 1189]];
  const hit = sizes.find(([, w, h]) => Math.abs(w - a) < 3 && Math.abs(h - b) < 3);
  return hit ? `${hit[0]} · ` : "";
}

function updateStatus() {
  const ref = currentRef();
  const n = session.state.pages.length;
  pageInput.value = n ? String(viewer.currentIndex + 1) : "";
  pageCount.textContent = n ? ` von ${n}` : "";
  if (ref) {
    const vp = session.viewport(ref, 1);
    const wmm = (vp.width * 25.4) / 72;
    const hmm = (vp.height * 25.4) / 72;
    sizeInfo.textContent = `${paperName(wmm, hmm)}${Math.round(wmm)} × ${Math.round(hmm)} mm`;
    const sc = session.state.scales[ref.id];
    scaleInfo.textContent = sc ? `Maßstab ${sc.label}` : "";
    scaleSel.value = sc ? (sc.label.startsWith("1:") ? sc.label.slice(2) : "cal") : "";
  } else {
    sizeInfo.textContent = "";
    scaleInfo.textContent = "";
  }
  portalInfo.replaceChildren(...(cur.portal ? [icon("portal", 14), cur.portal.status.text] : []));
  portalInfo.classList.toggle("offline", !!cur.portal && !cur.portal.status.ok);
  serverInfo.replaceChildren(...(settings().portalToken ? [serverSchild()] : []));
  zoomLabel.textContent = `${Math.round((viewer.scale / PX_PER_PT_100) * 100)} %`;
  zoomSlider.value = String(Math.round(scaleToSlider(viewer.scale)));
  hint.textContent = session.isOpen ? TOOL_HINTS[tools.tool] : "";
}

const ocrHooks = (): OcrHooks => {
  const d = cur;
  return { zeigen: () => setOcrSicht(true, d), bereich: () => setTool("ocrarea") };
};

/** Ansicht „Erkannter Text“ eines Registers an/aus */
function setOcrSicht(on: boolean, d: Doc = cur) {
  if (d.tools.ocrSicht === on) return;
  d.tools.ocrSicht = on;
  d.viewer.scroller.classList.toggle("ocr-sicht", on);
  d.viewer.redrawAnnots();
  if (d === cur) refreshUi();
}

function currentRef(): PageRef | undefined {
  return session.state.pages[viewer.currentIndex];
}

function zoomStep(dir: number) {
  const steps = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12].map((s) => s * PX_PER_PT_100);
  const cur = viewer.scale;
  const next = dir > 0 ? steps.find((s) => s > cur * 1.01) : [...steps].reverse().find((s) => s < cur * 0.99);
  if (next) viewer.setZoom(next);
}

// ---------- Oberfläche aktualisieren ----------
function refreshUi() {
  const open = session.isOpen;
  app.classList.toggle("empty", !open);
  for (const id of Object.keys(TOOL_HINTS)) ribbon.setActive(id, tools.tool === id);
  ribbon.setActive("formHl", showFormFields);
  const ocrDa = open && hatOcr(session);
  if (tools.ocrSicht && !ocrDa) setOcrSicht(false);
  ribbon.setActive("ocrView", tools.ocrSicht);
  for (const id of ["ocrView", "ocrCopy", "ocrTxt"]) ribbon.setEnabled(id, ocrDa);
  ribbon.setEnabled("undo", session.canUndo);
  ribbon.setEnabled("redo", session.canRedo);
  // nur mit dem Bauportal nutzbar: erst sichtbar, wenn verbunden oder ein Plan aus dem Bauportal offen ist
  ribbon.setVisible("invite", !!settings().portalToken || docs.some((d) => d.portal));
  // Reiter: „Office“ nur mit Bauportal-Verbindung; ist ein Office-Reiter vorn, nur „Office“
  const vorn = app.classList.contains("office-vorn");
  for (const id of ["pdf", "comment", "view"]) ribbon.reiterSichtbar(id, !vorn);
  ribbon.reiterSichtbar("office", vorn || !!settings().portalToken);
  if (!vorn && !settings().portalToken && ribbon.active === "office") ribbon.show("comment");
  const gb = document.querySelector<HTMLElement>('.rb[data-id="officeGroesse"] span');
  if (gb) gb.textContent = office.groesse === 1 ? "Größe 100 %" : "Größe 90 %";
  ribbon.setEnabled("officeGroesse", office.liste.length > 0);
  ribbon.setEnabled("invite", !!cur.portal?.plan.einladen || (!!settings().portalToken && open && !cur.portal));
  runde.zeige(cur.portal?.plan ?? null);
  (colorBox as any).render?.();
  for (const b of [widthBox, fillBox, sizeBox, fontBox]) (b.querySelector("select") as any)?.sync?.();
  updateStatus();
  updateTitle();
}

function updateTitle() {
  const t = session.isOpen && huelle.modus !== "vorn" ? `${session.dirty ? "• " : ""}${session.name} – ${huelle.name}` : huelle.name;
  document.title = t;
  void appWindow.setTitle(t).catch(() => undefined);
}

function setTool(t: ToolId) {
  if (!session.isOpen) return;
  if (session.readOnly && !["select", "hand"].includes(t)) {
    toast("Dieses PDF ist vom Ersteller gegen Änderungen geschützt.", "info");
    return;
  }
  tools.setTool(t);
  if (COMMENT_TOOLS.includes(t) && ribbon.active !== "comment") ribbon.show("comment");
}

// ---------- Öffnen / Speichern ----------
function recent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
}
function addRecent(path: string) {
  const list = [path, ...recent().filter((p) => p !== path)].slice(0, 10);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

function renderWelcome() {
  const list = recent();
  const openBtn = el("button", { class: "btn primary big" }, icon("open", 20), el("span", {}, "PDF öffnen"));
  openBtn.onclick = () => void openFile();
  const items = el("div", { class: "recent" });
  if (list.length) items.append(el("div", { class: "recent-title" }, "Zuletzt geöffnet"));
  for (const p of list) {
    const b = el("button", { class: "recent-item", title: p }, icon("fitPage", 16), el("span", {}, baseName(p)), el("span", { class: "muted path" }, p));
    b.onclick = () => void openFile(p);
    items.append(b);
  }
  welcome.replaceChildren(
    el("div", { class: "welcome-box" }, el("h1", {}, "Bauportal PDF-Editor"), el("p", { class: "muted" }, "PDF hierher ziehen oder öffnen"), openBtn, items),
  );
}

/** fragt bei ungespeicherten Änderungen; true = weitermachen */
async function confirmDiscard(): Promise<boolean> {
  if (!session.dirty) return true;
  const v = await choiceBox(
    "Ungespeicherte Änderungen",
    `„${session.name}“ wurde geändert. Änderungen speichern?`,
    [
      { label: "Abbrechen", value: "cancel" },
      { label: "Nicht speichern", value: "discard" },
      { label: "Speichern", value: "save", primary: true },
    ],
    "cancel",
  );
  if (v === "cancel") return false;
  if (v === "save") return save();
  return true;
}

async function loadBytes(bytes: Uint8Array, name: string, path: string | null) {
  let password: string | undefined;
  for (;;) {
    try {
      tools.setTool("select");
      search.hide();
      await session.load(bytes, name, path, password);
      if (path) addRecent(path);
      return;
    } catch (e) {
      if (e instanceof PasswordRequired) {
        const pw = await promptBox("Passwort", password ? "Falsches Passwort. Bitte erneut eingeben:" : `„${name}“ ist geschützt. Passwort:`, "", { type: "password" });
        if (pw === null) return;
        password = pw;
        continue;
      }
      await alertBox("Öffnen fehlgeschlagen", `„${name}“: ${String(e).replace(/^Error: /, "")}`);
      return;
    }
  }
}

/** die anderen geöffneten Register (als Quelle für Einfügen und Planvergleich) */
const otherTabs = () => docs.filter((d) => d !== cur && d.session.isOpen).map((d) => ({ name: d.session.name, session: d.session }));

/** PDFs öffnen – jede Datei in einem eigenen Register; verbunden mit dem Bauportal auch Pläne von dort */
/** Öffnen (Knopf, Ordnersymbol an den Registern, Strg+O): gleich der Dateiauswahl von Windows (Wunsch 04.12.2026) –
 *  Pläne aus dem Bauportal öffnet man im Bereich „Bauportal“ links. */
async function openFile(path?: string) {
  if (path) return openPaths([path]);
  const paths = await pickPdfs("PDF öffnen");
  if (paths.length) await openPaths(paths);
}

async function openPaths(paths: string[]) {
  for (const p of paths) {
    if (isPortalLink(p)) {
      await openPortal(p);
      continue;
    }
    // schon offen? dann nur hinwechseln
    const open = docs.find((d) => d.session.path === p);
    if (open) {
      activate(open);
      continue;
    }
    try {
      const bytes = await readFile(p);
      const doc = docForNewFile();
      await loadBytes(bytes, baseName(p), p);
      if (!doc.session.isOpen && docs.length > 1) await closeDoc(doc);
    } catch (e) {
      await alertBox("Öffnen fehlgeschlagen", String(e));
    }
  }
}

/** Plan aus dem Bauportal öffnen (Link pdfeditor://open?u=…) und die Skizzen abgleichen */
/** Neue Office-Datei aus dem Menüband: im gewählten Projekt, oberste Ebene (in einem Ordner: Rechtsklick in der Bauportal-Leiste) */
async function neueOfficeDatei() {
  const projekt = settings().portalProjekt;
  if (!projekt) {
    zeigePortalDateien();
    toast("Bitte zuerst in der Bauportal-Leiste ein Projekt wählen.", "info", 4000);
    return;
  }
  try {
    const pfad = await officeNeu(projekt, "");
    if (!pfad) return;
    window.dispatchEvent(new Event("portal-dateien"));   // die Bauportal-Leiste liest „Alle Dateien“ neu
    await openOffice(projekt, pfad);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error", 6000);
  }
}

/** Bauportal-Leiste mit „Alle Dateien“ zeigen */
function zeigePortalDateien() {
  sidebar.show("portal");
  window.dispatchEvent(new Event("portal-dateien"));
}

/** Word, Excel & Co. aus dem Bauportal in Bauportal Office (nur mit Verbindung) */
async function openOffice(projekt: string, pfad: string) {
  const bar = progress("Bauportal Office wird geöffnet", false);
  try {
    await office.oeffnen(projekt, pfad);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error", 6000);
  } finally {
    bar.close();
  }
}

async function openPortal(link: string) {
  const bar = progress("Plan wird aus dem Bauportal geladen", false);
  try {
    const { plan, pdf } = await loadPlan(link);
    bar.close();
    const open = docs.find((d) => d.portal?.plan.striche === plan.striche);
    if (open) return activate(open);
    const doc = docForNewFile();
    await loadBytes(pdf, plan.name, null);
    if (!doc.session.isOpen) return;
    doc.portal = new PortalSync(doc.session, plan, (st) => {
      renderTabs();
      if (doc === cur) updateStatus();
      if (!st.ok) toast(st.text, "error", 5000);
    });
    sidebar.refresh();   // Register „Zusammenarbeit“ erscheint
    if (doc === cur) refreshUi();   // Randleiste zeigt diesen Plan
    renderTabs();
    updateStatus();
    toast(`Verbunden mit dem Bauportal – Ihre Skizzen werden sofort übertragen${plan.wer ? ` (als ${plan.wer})` : ""}.`, "info", 4500);
  } catch (e) {
    bar.close();
    await alertBox("Bauportal", `Der Plan konnte nicht geladen werden: ${String(e).replace(/^Error: /, "")}`);
  }
}

/** Einladen (Wunsch 04.12.2026): die Eingeladenen bekommen dieselbe Datei angezeigt. Plan aus dem Bauportal: direkt.
 *  Eigene Datei vom Rechner: erst im Projekt teilen (als Dokument, Ordner „Skizzen“), dann diese Fassung öffnen – darauf skizzieren alle gemeinsam. */
const GETEILT = new WeakMap<Doc, Doc>();   // eigene Datei → ihr geteiltes Register (erneut einladen ohne neue Ablage)

/** Randleiste „Zusammenarbeit“ auf, Fokus ins Suchfeld der Kolleg:innen */
function zuRunde() {
  if (sidebar.active !== "runde") sidebar.show("runde");
  runde.einladenFokus();
}

async function einladenAktuell() {
  if (cur.portal) {
    return zuRunde();   // Randleiste: wer mitmacht, Kolleg:innen anwählen, Links
  }
  if (!settings().portalToken || !session.isOpen) return;
  const schon = GETEILT.get(cur);
  if (schon?.portal && docs.includes(schon)) {
    activate(schon);
    return zuRunde();
  }
  const lokal = cur;
  let liste: Projekt[];
  try {
    liste = (await projekte()).filter((p) => !p.archiviert);
  } catch (e) {
    return void (await alertBox("Einladen", String(e).replace(/^Error: /, "")));
  }
  const projekt = await projektWaehlen(liste, settings().portalProjekt);
  if (!projekt) return;
  const bar = progress("Datei wird im Projekt geteilt", false);
  let link: string;
  try {
    const pdf = await buildPdf();
    const ref = session.state.pages[0];
    const { canvas } = await session.renderPage(ref, 400 / session.viewport(ref, 1).width, { maxSide: 800 });
    link = await teilen(projekt, session.name, pdf, canvas.toDataURL("image/jpeg", 0.8).split(",")[1]);
  } catch (e) {
    bar.close();
    return void (await alertBox("Einladen", e instanceof ExportError ? e.message : `Die Datei konnte nicht geteilt werden: ${String(e).replace(/^Error: /, "")}`));
  }
  bar.close();
  await openPortal(link);
  const geteilt = (cur as Doc).portal;   // openPortal hat das neue Register aktiviert
  if (geteilt) {
    GETEILT.set(lokal, cur);
    toast("Geteilte Fassung geöffnet – hier skizziert ihr gemeinsam.", "info", 4500);
    zuRunde();
  }
}

/** Projekt fürs Teilen wählen (eigene Liste statt nativer Auswahl), vorgewählt das im Bereich Bauportal gewählte */
async function projektWaehlen(liste: Projekt[], vor: string): Promise<string | null> {
  let wahl = liste.some((p) => p.id === vor) ? vor : "";
  const such = el("input", { type: "search", class: "side-search", placeholder: "Projekt suchen" }) as HTMLInputElement;
  const box = el("div", { class: "cmp-pick-list" });
  const zeichnen = () => {
    const q = such.value.trim().toLowerCase();
    box.replaceChildren(...liste.filter((p) => !q || `${p.nummer} ${p.name}`.toLowerCase().includes(q)).map((p) => {
      const row = el("div", { class: "pt-row cmp-pick" + (p.id === wahl ? " sel" : "") }, el("span", { class: "pt-nr" }, p.nummer), el("span", {}, p.name));
      row.onclick = () => ((wahl = p.id), zeichnen());
      return row;
    }));
  };
  such.oninput = zeichnen;
  zeichnen();
  const ok = await modal({
    title: "Datei zum Einladen teilen",
    body: el("div", {}, el("p", {}, `„${session.name}“ wird im Bauportal beim gewählten Projekt geteilt, damit alle Eingeladenen dieselbe Datei sehen.`), such, box),
    buttons: [{ label: "Abbrechen", value: false }, { label: "Teilen und einladen", value: true, primary: true }],
    cancelValue: false,
    validate: () => (wahl ? true : (toast("Bitte ein Projekt wählen", "info"), false)),
  });
  return ok ? wahl : null;
}

/** Abgleich beenden – vorher Ausstehendes übertragen */
async function closePortal(doc: Doc) {
  if (!doc.portal) return;
  await doc.portal.flush();
  doc.portal.stop();
  doc.portal = undefined;
}

async function openFiles(files: File[]) {
  for (const f of files) {
    const doc = docForNewFile();
    await loadBytes(new Uint8Array(await f.arrayBuffer()), f.name, null);
    if (!doc.session.isOpen && docs.length > 1) await closeDoc(doc);
  }
}

/** fertiges PDF erzeugen – eine Stelle für Speichern, Extrahieren, Teilen, Exportieren, Kopieren in ein anderes Register.
 *  `protect: false` nur für Seiten, die in ein anderes Register wandern (dort gilt dessen Schutz). */
async function buildPdf(state: DocState = session.state, opts: { flatten?: boolean; from?: Session; protect?: boolean } = {}): Promise<Uint8Array> {
  const s = opts.from ?? session;
  if (s.readOnly) throw new ExportError("Dieses PDF ist vom Ersteller gegen Änderungen geschützt. Ansehen und Drucken sind möglich, Speichern nicht.");
  let bytes = await exportPdf(await s.exportSources(), state, { author: settings().name || undefined, flatten: opts.flatten });
  if (s.protection && opts.protect !== false) bytes = await protectPdf(bytes, s.protection);
  return bytes;
}

/** Seiten aus einem anderen Register hier einfügen (Kopie mit Anmerkungen und Textänderungen) */
async function copyPagesFrom(from: Doc, ids: string[], at: number) {
  const st = from.session.state;
  try {
    const bytes = await buildPdf({ ...st, pages: st.pages.filter((p) => ids.includes(p.id)) }, { from: from.session, protect: false });
    await insertSources([{ bytes, name: from.session.name }], at);
  } catch (e) {
    await alertBox("Seiten kopieren", e instanceof ExportError ? e.message : String(e));
  }
}

/** true = gespeichert */
async function save(as = false): Promise<boolean> {
  if (!session.isOpen) return false;
  tools.commitEditor();
  let path = session.path;
  if (as || !path) {
    path = await pickSavePath(session.name || "Dokument.pdf");
    if (!path) return false;
    if (!path.toLowerCase().endsWith(".pdf")) path += ".pdf";
  }
  const prog = progress("Speichern", false);
  prog.set(0, 1, "PDF wird erstellt …");
  try {
    const bytes = await buildPdf();
    prog.set(1, 2, "Datei wird geschrieben …");
    await writeFile(path, bytes);
    session.markSaved(path, baseName(path));
    void discardBackup(cur.key);
    addRecent(path);
    prog.close();
    toast("Gespeichert");
    return true;
  } catch (e) {
    prog.close();
    await alertBox("Speichern fehlgeschlagen", e instanceof ExportError ? e.message : String(e).replace(/^Error: /, ""));
    return false;
  }
}

async function exportFlat() {
  if (!session.isOpen) return;
  const base = session.name.replace(/\.pdf$/i, "");
  const path = await pickSavePath(`${base} (eingebrannt).pdf`);
  if (!path) return;
  const prog = progress("Exportieren", false);
  try {
    prog.set(0, 1, "PDF wird erstellt …");
    await writeFile(path, await buildPdf(session.state, { flatten: true }));
    prog.close();
    toast("PDF mit eingebrannten Anmerkungen gespeichert");
  } catch (e) {
    prog.close();
    await alertBox("Exportieren fehlgeschlagen", e instanceof ExportError ? e.message : String(e));
  }
}

async function exportImages() {
  if (!session.isOpen) return;
  const dpiSel = el("select", {}) as HTMLSelectElement;
  for (const d of [72, 150, 200, 300]) dpiSel.append(el("option", { value: String(d) }, `${d} dpi${d === 150 ? " (Bildschirm/E-Mail)" : d === 300 ? " (Druck)" : ""}`));
  dpiSel.value = "150";
  const ok = await modal({
    title: "Seiten als Bilder",
    body: el("div", {}, el("label", { class: "field" }, el("span", {}, "Auflösung"), dpiSel), el("p", { class: "muted" }, "Jede Seite wird als PNG-Datei mit allen Anmerkungen in einen Ordner gespeichert.")),
    buttons: [{ label: "Abbrechen", value: false }, { label: "Ordner wählen …", value: true, primary: true }],
    cancelValue: false,
  });
  if (!ok) return;
  const dir = await pickFolder("Zielordner für die Bilder");
  if (!dir) return;
  const dpi = Number(dpiSel.value);
  const prog = progress("Seiten als Bilder");
  let doc = -1;
  try {
    // fertiges PDF (mit Anmerkungen) in PDFium öffnen und Seite für Seite zeichnen
    const bytes = await exportPdf(await session.exportSources(), session.state, { flatten: true });
    const eng = await openPdf(bytes);
    doc = eng.doc;
    const base = session.name.replace(/\.pdf$/i, "");
    for (let i = 0; i < eng.pages.length; i++) {
      if (prog.cancelled) break;
      prog.set(i, eng.pages.length, `Seite ${i + 1} von ${eng.pages.length} …`);
      const p = eng.pages[i];
      const vp = new PageViewport(p.bbox, p.rotate, dpi / 72);
      const W = Math.round(vp.width);
      const H = Math.round(vp.height);
      const c = document.createElement("canvas");
      c.width = W;
      c.height = H;
      const ctx = c.getContext("2d")!;
      for (let y = 0; y < H; y += 2048)
        for (let x = 0; x < W; x += 2048) ctx.putImageData(await renderTile(doc, i, W, H, 0, x, y, Math.min(2048, W - x), Math.min(2048, H - y)), x, y);
      const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), "image/png"));
      await writeFile(joinPath(dir, `${base} S. ${String(i + 1).padStart(String(eng.pages.length).length, "0")}.png`), new Uint8Array(await blob.arrayBuffer()));
    }
    prog.close();
    toast("Bilder gespeichert");
  } catch (e) {
    prog.close();
    await alertBox("Exportieren fehlgeschlagen", String(e));
  } finally {
    if (doc >= 0) void closePdf(doc);
  }
}

function showBackstage(page?: BackstagePage) {
  tools.commitEditor();
  openBackstage(session, {
    open: (p) => void openFile(p),
    save: () => void save(),
    saveAs: () => void save(true),
    exportFlat: () => void exportFlat(),
    exportImages: () => void exportImages(),
    print: () => void doPrint(),
    close: () => void closeDoc(cur),
    recent,
    checkUpdates: () => void checkForUpdates(true),
    openLog: () => void openLogFile(),
  }, page);
}

async function doPrint() {
  if (!session.isOpen) return;
  tools.commitEditor();
  await printDocument({ session, currentIndex: viewer.currentIndex, selectedIds: thumbs.selection(), preview: (ref) => viewer.preview(ref), visible: visibleArea() });
}

/** sichtbarer Ausschnitt der aktuellen Seite im PDF-Raum (für „Sichtbaren Bereich drucken“) */
function visibleArea(): { index: number; rect: Rect } | null {
  const index = viewer.currentIndex;
  const ref = session.state.pages[index];
  const pv = ref && viewer.pageView(ref.id);
  if (!pv) return null;
  const p = pv.el.getBoundingClientRect(), s = viewer.scroller.getBoundingClientRect();
  const x0 = Math.max(p.left, s.left), x1 = Math.min(p.right, s.right), y0 = Math.max(p.top, s.top), y1 = Math.min(p.bottom, s.bottom);
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  const a = pv.vp.toPdf({ x: x0 - p.left, y: y0 - p.top }), b = pv.vp.toPdf({ x: x1 - p.left, y: y1 - p.top });
  return { index, rect: normRect(a, b) };
}

// ---------- Seiten ----------
function movePages(ids: string[], toIndex: number) {
  session.update((s) => {
    const moving = s.pages.filter((p) => ids.includes(p.id));
    const before = s.pages.slice(0, toIndex).filter((p) => !ids.includes(p.id)).length;
    const rest = s.pages.filter((p) => !ids.includes(p.id));
    const pages = [...rest.slice(0, before), ...moving, ...rest.slice(before)];
    if (pages.every((p, i) => p === s.pages[i])) return s;
    return { ...s, pages };
  });
}

function rotatePages(ids: string[], deg: number) {
  if (!ids.length) return;
  session.update((s) => ({ ...s, pages: s.pages.map((p) => (ids.includes(p.id) ? { ...p, rot: (((p.rot + deg) % 360) + 360) % 360 } : p)) }));
}

async function deletePages(ids: string[]) {
  if (!ids.length) return;
  if (ids.length >= session.state.pages.length) {
    toast("Mindestens eine Seite muss bleiben.", "info");
    return;
  }
  if (ids.length > 1 && !(await confirmBox("Seiten löschen", `${ids.length} Seiten löschen?`, "Löschen"))) return;
  session.update((s) => {
    const annots = { ...s.annots };
    const scales = { ...s.scales };
    for (const id of ids) {
      delete annots[id];
      delete scales[id];
    }
    return { ...s, pages: s.pages.filter((p) => !ids.includes(p.id)), annots, scales };
  });
  thumbs.selected.clear();
}

function insertBlank() {
  const ref = currentRef();
  if (!ref) return;
  const vp = session.viewport(ref, 1);
  const blank: PageRef = { id: uid("p"), src: -1, index: 0, rot: 0, size: { w: vp.width, h: vp.height } };
  const at = viewer.currentIndex + 1;
  session.update((s) => ({ ...s, pages: [...s.pages.slice(0, at), blank, ...s.pages.slice(at)] }));
  viewer.goTo(at);
}

async function addSourceWithPassword(bytes: Uint8Array, name: string): Promise<{ src: number; annots: Map<number, Annot[]> } | null> {
  let password: string | undefined;
  for (;;) {
    try {
      return await session.addSource(bytes, name, password);
    } catch (e) {
      if (e instanceof PasswordRequired) {
        const pw = await promptBox("Passwort", `„${name}“ ist geschützt. Passwort:`, "", { type: "password" });
        if (pw === null) return null;
        password = pw;
        continue;
      }
      toast(`„${name}“: ${String(e)}`, "error");
      return null;
    }
  }
}

async function insertSources(list: { bytes: Uint8Array; name: string }[], at: number) {
  const refs: PageRef[] = [];
  const annots: Record<string, Annot[]> = {};
  for (const f of list) {
    const added = await addSourceWithPassword(f.bytes, f.name);
    if (added === null) continue;
    const { src } = added;
    session.sources[src].pages.forEach((_, i) => {
      const ref = { id: uid("p"), src, index: i, rot: 0 };
      refs.push(ref);
      const a = added.annots.get(i);
      // Anmerkungen der eingefügten Datei mit neuen IDs übernehmen
      if (a?.length) annots[ref.id] = a.map((x) => ({ ...x, id: uid("a") }));
    });
  }
  if (!refs.length) return;
  session.update((s) => ({ ...s, pages: [...s.pages.slice(0, at), ...refs, ...s.pages.slice(at)], annots: { ...s.annots, ...annots } }));
  toast(`${refs.length} Seite(n) eingefügt`);
}

async function insertFromDialog(atEnd = false) {
  if (!session.isOpen) return void openFile();
  const qs = await waehleQuellen({ titel: atEnd ? "PDFs anhängen" : "Seiten aus PDF einfügen", knopf: atEnd ? "Anhängen" : "Einfügen", mehrere: true, tabs: otherTabs() });
  if (!qs) return;
  const at = atEnd ? session.state.pages.length : viewer.currentIndex + 1;
  const bar = qs.some((q) => "pfad" in q) ? progress("Pläne werden aus dem Bauportal geladen", false) : null;
  try {
    const list: { bytes: Uint8Array; name: string }[] = [];
    for (const q of qs) {
      if ("datei" in q) list.push({ bytes: await readFile(q.datei), name: baseName(q.datei) });
      else if ("pfad" in q) list.push({ bytes: await planPdf(q.pfad), name: q.name });
      else list.push({ bytes: await buildPdf(q.tab.session.state, { from: q.tab.session, protect: false }), name: q.tab.name });
    }
    bar?.close();
    await insertSources(list, at);
  } catch (e) {
    bar?.close();
    await alertBox("Einfügen fehlgeschlagen", e instanceof ExportError ? e.message : String(e));
  }
}

async function insertFiles(files: File[], at: number) {
  const list = await Promise.all(files.map(async (f) => ({ bytes: new Uint8Array(await f.arrayBuffer()), name: f.name })));
  if (!session.isOpen) {
    await loadBytes(list[0].bytes, list[0].name, null);
    if (list.length > 1) await insertSources(list.slice(1), session.state.pages.length);
    return;
  }
  await insertSources(list, at);
}

function subsetState(ids: string[]): DocState {
  const s = session.state;
  return { ...s, pages: s.pages.filter((p) => ids.includes(p.id)) };
}

async function extractPages(ids: string[]) {
  if (!ids.length) return;
  const nums = ids.map((id) => session.state.pages.findIndex((p) => p.id === id) + 1);
  const base = session.name.replace(/\.pdf$/i, "");
  const path = await pickSavePath(`${base} S. ${compactRange(nums)}.pdf`);
  if (!path) return;
  try {
    await writeFile(path, await buildPdf(subsetState(ids)));
    toast(`${ids.length} Seite(n) gespeichert`);
  } catch (e) {
    await alertBox("Extrahieren fehlgeschlagen", e instanceof ExportError ? e.message : String(e));
  }
}

function compactRange(nums: number[]): string {
  const out: string[] = [];
  let start = nums[0];
  let prev = nums[0];
  for (const n of [...nums.slice(1), NaN]) {
    if (n === prev + 1) {
      prev = n;
      continue;
    }
    out.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = prev = n;
  }
  return out.join(",");
}

async function splitDocument() {
  const pages = session.state.pages;
  if (pages.length < 2) return toast("Das Dokument hat nur eine Seite.", "info");
  const input = el("input", { type: "number", min: "1", max: String(pages.length - 1), value: "1" }) as HTMLInputElement;
  const ok = await modal({
    title: "Dokument teilen",
    body: el("div", {}, el("label", { class: "field" }, el("span", {}, "Seiten pro Datei"), input), el("p", { class: "muted" }, "Die Teile werden in einen Ordner gespeichert, z. B. „Name Teil 1 (S. 1-3).pdf“.")),
    buttons: [{ label: "Abbrechen", value: false }, { label: "Ordner wählen …", value: true, primary: true }],
    cancelValue: false,
  });
  if (!ok) return;
  const n = Math.max(1, parseInt(input.value, 10) || 1);
  const dir = await pickFolder("Zielordner für die Teile");
  if (!dir) return;
  const base = session.name.replace(/\.pdf$/i, "");
  const prog = progress("Teilen");
  try {
    const parts = Math.ceil(pages.length / n);
    for (let i = 0; i < parts; i++) {
      if (prog.cancelled) break;
      prog.set(i, parts, `Teil ${i + 1} von ${parts} …`);
      const ids = pages.slice(i * n, i * n + n).map((p) => p.id);
      const from = i * n + 1;
      const to = Math.min(pages.length, i * n + n);
      const name = `${base} Teil ${i + 1} (S. ${from === to ? from : `${from}-${to}`}).pdf`;
      await writeFile(joinPath(dir, name), await buildPdf(subsetState(ids)));
    }
    prog.close();
    toast(`${parts} Dateien gespeichert`);
  } catch (e) {
    prog.close();
    await alertBox("Teilen fehlgeschlagen", e instanceof ExportError ? e.message : String(e));
  }
}

function insertCompareImage(ref: PageRef, dataUrl: string) {
  const vp = session.viewport(ref, 1);
  const page: PageRef = { id: uid("p"), src: -1, index: 0, rot: 0, size: { w: vp.width, h: vp.height } };
  const at = session.state.pages.findIndex((p) => p.id === ref.id) + 1;
  session.update((s) => ({
    ...s,
    pages: [...s.pages.slice(0, at), page, ...s.pages.slice(at)],
    annots: { ...s.annots, [page.id]: [{ id: uid("a"), type: "image", rect: { x: 0, y: 0, w: vp.width, h: vp.height }, dataUrl, angle: 0 }] },
  }));
}

async function resetForm() {
  if (!Object.keys(session.state.form).length) return toast("Keine Formulareingaben vorhanden.", "info");
  if (!(await confirmBox("Formular zurücksetzen", "Alle Eingaben im Formular verwerfen?", "Zurücksetzen"))) return;
  session.update((s) => ({ ...s, form: {} }));
}

function pageMenu(ids: string[], x: number, y: number) {
  const n = ids.length;
  showMenu([
    { label: "Rechts drehen", icon: "rotateRight", run: () => rotatePages(ids, 90) },
    { label: "Links drehen", icon: "rotateLeft", run: () => rotatePages(ids, -90) },
    "-",
    { label: n > 1 ? `${n} Seiten extrahieren …` : "Seite extrahieren …", icon: "extract", run: () => void extractPages(ids) },
    { label: "Leere Seite danach", icon: "blank", run: () => {
      viewer.goTo(session.state.pages.findIndex((p) => p.id === ids[n - 1]));
      insertBlank();
    } },
    { label: "Seiten aus Datei danach einfügen …", icon: "insert", run: () => {
      viewer.currentIndex = session.state.pages.findIndex((p) => p.id === ids[n - 1]);
      void insertFromDialog();
    } },
    "-",
    { label: n > 1 ? `${n} Seiten löschen` : "Seite löschen", icon: "trash", danger: true, run: () => void deletePages(ids) },
  ], x, y);
}

// ---------- Anmerkungen: Zwischenablage, Reihenfolge, Eigenschaften ----------
let clip: Annot[] = [];

function copySelected() {
  const m = tools.mehr;
  const liste = m ? session.annotsOf(m.pageId).filter((a) => m.ids.includes(a.id)) : [tools.selected()].filter((a): a is Annot => !!a);
  if (!liste.length) return false;
  clip = liste.map((a) => structuredClone(a));
  toast(liste.length > 1 ? `${liste.length} Anmerkungen kopiert` : "Kopiert", "info", 1200);
  return true;
}

function pasteAnnots(pageId?: string) {
  if (!clip.length) return;
  const ref = pageId ? session.pageOf(pageId) : currentRef();
  if (!ref) return;
  // leicht versetzt, damit die Kopie sichtbar ist
  // eine Kopie ist ein neuer Strich: ohne die Kennung des Bauportals des Originals
  const added = clip.map((a) => ({ ...moveAnnot(a, 12, -12), id: uid("a"), created: new Date().toISOString(), modified: undefined, remote: undefined }));
  clip = added.map((a) => structuredClone(a));
  session.setAnnots(ref.id, [...session.annotsOf(ref.id), ...added]);
  tools.waehleAlle(ref.id, added.map((a) => a.id));
}

function duplicateSelected() {
  const pageId = tools.selection?.pageId ?? tools.mehr?.pageId;
  if (!pageId || !copySelected()) return;
  pasteAnnots(pageId);
}

function reorder(front: boolean) {
  const sel = tools.selection;
  if (!sel) return;
  const list = session.annotsOf(sel.pageId);
  const a = list.find((x) => x.id === sel.id);
  if (!a) return;
  const rest = list.filter((x) => x.id !== sel.id);
  session.setAnnots(sel.pageId, front ? [...rest, a] : [a, ...rest]);
}

/** Eigenschaften einer Anmerkung (Farbe, Strich, Füllung, Größe, Text) */
async function annotProperties(pageId: string, a: Annot) {
  const rows: HTMLElement[] = [];
  const get: (() => Partial<Annot>)[] = [];
  // bei „Text ändern“ ohne gewählte Farbe gilt die des Originals (schwarz angezeigt)
  if ("color" in a || a.type === "textedit") {
    const c = el("input", { type: "color", value: (a as { color?: string }).color ?? "#000000" }) as HTMLInputElement;
    rows.push(el("label", { class: "bs-prop" }, el("span", {}, "Farbe"), c));
    get.push(() => ({ color: c.value }) as Partial<Annot>);
  }
  if ("width" in a) {
    const w = el("input", { type: "number", min: "0.25", max: "50", step: "0.25", value: String(a.width) }) as HTMLInputElement;
    rows.push(el("label", { class: "bs-prop" }, el("span", {}, "Strichstärke (pt)"), w));
    get.push(() => ({ width: Math.max(0.25, Number(w.value) || 1) }) as Partial<Annot>);
  }
  if (a.type === "rect" || a.type === "ellipse") {
    const on = el("input", { type: "checkbox" }) as HTMLInputElement;
    on.checked = !!a.fill;
    const f = el("input", { type: "color", value: a.fill ?? "#ffffff" }) as HTMLInputElement;
    rows.push(el("label", { class: "bs-prop" }, el("span", {}, "Füllung"), el("div", { class: "row" }, on, f)));
    get.push(() => ({ fill: on.checked ? f.value : undefined }) as Partial<Annot>);
  }
  if (a.type === "text") {
    const sz = el("input", { type: "number", min: "4", max: "200", value: String(a.size) }) as HTMLInputElement;
    rows.push(el("label", { class: "bs-prop" }, el("span", {}, "Schriftgröße (pt)"), sz));
    get.push(() => ({ size: Math.max(4, Number(sz.value) || 12) }) as Partial<Annot>);
  }
  if (a.type === "text" || a.type === "note") {
    const t = el("textarea", { rows: "4" }) as HTMLTextAreaElement;
    t.value = a.text;
    rows.push(el("label", { class: "field" }, el("span", {}, "Text"), t));
    get.push(() => ({ text: t.value }) as Partial<Annot>);
  }
  if (a.type === "stamp") {
    const t = el("input", { type: "text", value: a.text }) as HTMLInputElement;
    const sub = el("input", { type: "text", value: a.sub }) as HTMLInputElement;
    rows.push(el("label", { class: "bs-prop" }, el("span", {}, "Stempeltext"), t), el("label", { class: "bs-prop" }, el("span", {}, "Zusatzzeile"), sub));
    get.push(() => ({ text: t.value.toUpperCase(), sub: sub.value }) as Partial<Annot>);
  }
  const info = [a.author ? `Verfasser: ${a.author}` : "", a.created ? `Erstellt: ${new Date(a.created).toLocaleString("de-DE")}` : "", a.modified ? `Geändert: ${new Date(a.modified).toLocaleString("de-DE")}` : ""].filter(Boolean);
  if (info.length) rows.push(el("p", { class: "muted" }, info.join(" · ")));
  const ok = await modal({ title: "Eigenschaften", body: el("div", { class: "props-dlg" }, ...rows), buttons: [{ label: "Abbrechen", value: false }, { label: "Übernehmen", value: true, primary: true }], cancelValue: false });
  if (!ok) return;
  session.replaceAnnot(pageId, Object.assign({}, a, ...get.map((g) => g())) as Annot);
}

const LABELS: Partial<Record<Annot["type"], string>> = {
  ink: "Freihand", line: "Linie", arrow: "Pfeil", rect: "Rechteck", ellipse: "Ellipse", highlight: "Markierung",
  underline: "Unterstreichung", strike: "Durchstreichung", text: "Textfeld", note: "Kommentar", image: "Bild/Unterschrift",
  stamp: "Stempel", textedit: "Textänderung", measure: "Längenmessung", area: "Flächenmessung",
};

/** Textauswahl auf der Seite in PDF-Rechtecke je Zeile umrechnen */
function selectionQuads(pv: { el: HTMLElement; vp: PageViewport }, range: Range): Rect[] {
  const pr = pv.el.getBoundingClientRect();
  const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
  // Zeilen zusammenfassen (gleiche Höhe)
  const lines: DOMRect[] = [];
  for (const r of rects) {
    const same = lines.find((l) => Math.abs(l.top + l.height / 2 - (r.top + r.height / 2)) < Math.min(l.height, r.height) / 2);
    if (same) {
      const x0 = Math.min(same.left, r.left);
      const x1 = Math.max(same.right, r.right);
      const y0 = Math.min(same.top, r.top);
      const y1 = Math.max(same.bottom, r.bottom);
      lines[lines.indexOf(same)] = new DOMRect(x0, y0, x1 - x0, y1 - y0);
    } else lines.push(r);
  }
  return lines.map((l) => normRect(pv.vp.toPdf({ x: l.left - pr.left, y: l.top - pr.top }), pv.vp.toPdf({ x: l.right - pr.left, y: l.bottom - pr.top })));
}

function onPageContextMenu(e: MouseEvent) {
  if (!session.isOpen) return;
  const loc = viewer.locate({ x: e.clientX, y: e.clientY });
  if (!loc) return;
  e.preventDefault();
  const { pv, pdf } = loc;
  const ro = session.readOnly;
  // 1. Textauswahl
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount && pv.textEl.contains(sel.anchorNode)) {
    const quads = selectionQuads(pv, sel.getRangeAt(0));
    const text = sel.toString();
    showMenu([
      { label: "Kopieren", icon: "copy", hint: "Strg+C", run: () => void navigator.clipboard.writeText(text).then(() => toast("Text kopiert", "info", 1200)) },
      "-",
      { label: "Markieren", icon: "highlight", disabled: ro, run: () => (tools.markText(pv.ref.id, "highlight", quads), sel.removeAllRanges()) },
      { label: "Unterstreichen", icon: "underline", disabled: ro, run: () => (tools.markText(pv.ref.id, "underline", quads), sel.removeAllRanges()) },
      { label: "Durchstreichen", icon: "strike", disabled: ro, run: () => (tools.markText(pv.ref.id, "strike", quads), sel.removeAllRanges()) },
    ], e.clientX, e.clientY);
    return;
  }
  // 2. Anmerkung
  const a = ro ? null : tools.annotAt(pv, pdf);
  if (a && tools.mehr?.pageId === pv.ref.id && tools.mehr.ids.includes(a.id)) {   // mehrere gewählt: gemeinsam kopieren oder löschen
    const n = tools.mehr.ids.length;
    showMenu([
      { label: "Kopieren", icon: "copy", hint: "Strg+C", run: () => copySelected() },
      { label: "Duplizieren", icon: "files", hint: "Strg+D", run: () => duplicateSelected() },
      "-",
      { label: `${n} Anmerkungen löschen`, icon: "trash", hint: "Entf", danger: true, run: () => tools.deleteSelected() },
    ], e.clientX, e.clientY);
    return;
  }
  if (a) {
    if (tools.tool !== "select") tools.setTool("select");
    tools.select(pv.ref.id, a.id);
    const editable = ["text", "textedit", "note", "stamp"].includes(a.type);
    showMenu([
      ...(editable ? [{ label: "Bearbeiten", icon: "edit" as const, run: () => tools.editAnnot(pv, a) }] : []),
      { label: `Eigenschaften (${LABELS[a.type] ?? a.type}) …`, icon: "settings", run: () => void annotProperties(pv.ref.id, a) },
      "-",
      { label: "Kopieren", icon: "copy", hint: "Strg+C", run: () => copySelected() },
      { label: "Duplizieren", icon: "files", hint: "Strg+D", run: () => duplicateSelected() },
      "-",
      { label: "In den Vordergrund", icon: "up", run: () => reorder(true) },
      { label: "In den Hintergrund", icon: "down", run: () => reorder(false) },
      "-",
      { label: "Löschen", icon: "trash", hint: "Entf", danger: true, run: () => tools.deleteSelected() },
    ], e.clientX, e.clientY);
    return;
  }
  // 3. Seite
  showMenu([
    { label: "Einfügen", icon: "clipboard", hint: "Strg+V", disabled: ro || !clip.length, run: () => pasteAnnots(pv.ref.id) },
    "-",
    { label: "Textfeld hier", icon: "text", disabled: ro, run: () => tools.textAt(pv, pdf) },
    { label: "Kommentar hier", icon: "note", disabled: ro, run: () => tools.noteAt(pv, pdf) },
    { label: `Stempel „${tools.props.stamp.text}“ hier`, icon: "stamp", disabled: ro, run: () => tools.stampAt(pv, pdf) },
    "-",
    { label: "Seite rechts drehen", icon: "rotateRight", disabled: ro, run: () => rotatePages([pv.ref.id], 90) },
    { label: "Seite links drehen", icon: "rotateLeft", disabled: ro, run: () => rotatePages([pv.ref.id], -90) },
    { label: "Seite extrahieren …", icon: "extract", disabled: ro, run: () => void extractPages([pv.ref.id]) },
    { label: "Seite löschen", icon: "trash", danger: true, disabled: ro || session.state.pages.length < 2, run: () => void deletePages([pv.ref.id]) },
  ], e.clientX, e.clientY);
}

// ---------- Anhänge ----------
async function saveAttachment(i: number) {
  const a = session.structure.attachments[i];
  if (!a) return;
  const path = await pickSavePathAny(a.name);
  if (!path) return;
  await writeFile(path, a.bytes);
  toast(`„${a.name}“ gespeichert`);
}

async function openAttachment(i: number) {
  const a = session.structure.attachments[i];
  if (!a) return;
  try {
    const path = joinPath(await tempDir(), a.name.replace(/[\\/:*?"<>|]/g, "_"));
    await writeFile(path, a.bytes);
    await openPath(path);
  } catch (e) {
    toast("Anhang konnte nicht geöffnet werden: " + String(e), "error");
  }
}

// ---------- Unterschrift / Bild ----------
async function startSignature() {
  if (!session.isOpen) return;
  const img = await chooseSignature();
  if (!img) return;
  tools.pending = img;
  setTool("signature");
  toast("Klicken, wo die Unterschrift hin soll", "info");
}

async function startImage() {
  if (!session.isOpen) return;
  try {
    const img = await chooseImage();
    if (!img) return;
    tools.pending = img;
    setTool("image");
  } catch (e) {
    toast(String(e), "error");
  }
}

// ---------- Tastatur ----------
window.addEventListener("keydown", (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (e.key === "F1") return e.preventDefault(), showBackstage("help");
  if (ctrl && k === "o") return e.preventDefault(), void openFile();
  if (ctrl && (e.key === "Tab" || e.key === "PageDown" || e.key === "PageUp") && docs.length > 1) {
    e.preventDefault();
    const dir = e.key === "PageUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1;
    return activate(docs[(docs.indexOf(cur) + dir + docs.length) % docs.length]);
  }
  if (ctrl && k === "w") return e.preventDefault(), void closeDoc(cur);
  if (!session.isOpen) return;
  if (ctrl && k === "s") return e.preventDefault(), void save(e.shiftKey);
  if (ctrl && k === "p") return e.preventDefault(), void doPrint();
  if (ctrl && k === "f") return e.preventDefault(), search.show();
  if (e.key === "F3") return e.preventDefault(), search.step(e.shiftKey ? -1 : 1);
  if (isTyping(e)) return;
  if (ctrl && k === "c" && !window.getSelection()?.toString() && (tools.selection || tools.mehr)) return e.preventDefault(), void copySelected();
  if (ctrl && k === "v" && clip.length && !session.readOnly) return e.preventDefault(), pasteAnnots();
  if (ctrl && k === "d" && (tools.selection || tools.mehr)) return e.preventDefault(), duplicateSelected();
  if (ctrl && k === "z" && !e.shiftKey) return e.preventDefault(), session.undo();
  if (ctrl && (k === "y" || (k === "z" && e.shiftKey))) return e.preventDefault(), session.redo();
  if (ctrl && (k === "+" || k === "=")) return e.preventDefault(), zoomStep(1);
  if (ctrl && k === "-") return e.preventDefault(), zoomStep(-1);
  if (ctrl && k === "0") return e.preventDefault(), viewer.fitPage();
  if (ctrl) return;
  if (tools.key(e)) return e.preventDefault();
  if (e.key === "PageDown") return e.preventDefault(), viewer.goTo(Math.min(session.state.pages.length - 1, viewer.currentIndex + 1));
  if (e.key === "PageUp") return e.preventDefault(), viewer.goTo(Math.max(0, viewer.currentIndex - 1));
  if (e.key === "Home") return e.preventDefault(), viewer.goTo(0);
  if (e.key === "End") return e.preventDefault(), viewer.goTo(session.state.pages.length - 1);
  const shortcuts: Record<string, ToolId> = { v: "select", h: "hand", e: "textedit", t: "text", m: "measure" };
  if (shortcuts[k] && !e.altKey) return setTool(shortcuts[k]);
});

// Dateien ins Fenster ziehen: öffnen
center.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types.includes("Files")) {
    e.preventDefault();
    center.classList.add("drop");
  }
});
center.addEventListener("dragleave", () => center.classList.remove("drop"));
center.addEventListener("drop", async (e) => {
  center.classList.remove("drop");
  const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.name.toLowerCase().endsWith(".pdf"));
  if (!files.length) return;
  e.preventDefault();
  if (session.isOpen) {
    const v = await choiceBox("PDF abgelegt", files.length > 1 ? `${files.length} Dateien` : `„${files[0].name}“`, [
      { label: "Abbrechen", value: "" },
      { label: "Seiten anhängen", value: "append" },
      { label: files.length > 1 ? "In neuen Registern öffnen" : "In neuem Register öffnen", value: "open", primary: true },
    ], "");
    if (v === "append") return void insertFiles(files, session.state.pages.length);
    if (v !== "open") return;
  }
  await openFiles(files);
});
// Browser soll abgelegte Dateien nie selbst öffnen
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

// Schließen mit ungespeicherten Änderungen (alle Register)
void appWindow.onCloseRequested(async (e) => {
  const dirty = docs.filter((d) => d.session.dirty);
  if (!dirty.length && !docs.some((d) => d.portal)) return;
  e.preventDefault();
  for (const d of dirty) {
    activate(d);
    if (!(await confirmDiscard())) return;
  }
  for (const d of docs) {
    await closePortal(d);
    await discardBackup(d.key);
  }
  await appWindow.destroy();
});

// Doppelklick auf PDF in Windows, während das Programm läuft: neues Register
void listen<string[]>("open-files", (e) => {
  if (zweitfenster) return;   // weitere Fenster der Hülle: das Hauptfenster öffnet
  void appWindow.unminimize().catch(() => undefined);
  void appWindow.setFocus().catch(() => undefined);
  void openPaths(e.payload);
});

// Heruntergeladen (Bauportal Office „Herunterladen als …“): ein PDF gleich als Register, sonst Meldung mit dem Ort
void listen<[string | null, boolean]>("heruntergeladen", (e) => {
  if (zweitfenster) return;
  const [pfad, ok] = e.payload;
  if (!ok || !pfad) return toast("Herunterladen hat nicht geklappt.", "error", 5000);
  if (/\.pdf$/i.test(pfad)) void openPaths([pfad]);
  toast(`Heruntergeladen: ${pfad}`, "ok", 5000);
});

// ---------- Updates / Fehlerprotokoll ----------
function checkForUpdates(manual: boolean) {
  return checkUpdates(manual, () => docs.filter((d) => d.session.dirty).map((d) => d.session.name));
}
async function openLogFile() {
  const p = await invoke<string | null>("log_path").catch(() => null);
  if (!p) return toast("Kein Fehlerprotokoll vorhanden.", "info");
  try {
    await openPath(p);
  } catch {
    toast(`Noch keine Fehler protokolliert (${p}).`, "info");
  }
}

// ---------- Start ----------
activate(cur);
renderWelcome();
void invoke<string>("user_name").then(initName).catch(() => undefined);
void (async () => {
  if (zweitfenster) {   // weiteres Fenster der Hülle: nur das eine PDF
    if (zweitfenster.link) await openPortal(zweitfenster.link);
    if (zweitfenster.pfad) await openPaths([zweitfenster.pfad]);
    setInterval(() => docs.forEach((d) => void backup(d)), 60_000);
    return;
  }
  const found = await findBackups();
  if (found.length) {
    if (await askRestore(found)) {
      for (const f of found) {
        try {
          const d = docForNewFile();
          await d.session.restore(await loadBackup(f.dir, f.snap));
          d.key = f.key; // gleiche Sicherung weiterführen
        } catch (e) {
          toast(`„${f.snap.name}“ konnte nicht wiederhergestellt werden: ${String(e)}`, "error");
          await discardBackup(f.key);
        }
      }
    } else {
      for (const f of found) await discardBackup(f.key);
    }
  }
  const paths = await startupFiles().catch(() => [] as string[]);
  if (paths.length) await openPaths(paths);
  // nach Updates suchen: beim Start und danach alle 4 Stunden, solange das Programm läuft
  if (settings().autoUpdate) void checkForUpdates(false);
  setInterval(() => settings().autoUpdate && void checkForUpdates(false), 4 * 3600_000);
  // automatische Sicherung: jede Minute prüfen, ob eine fällig ist
  setInterval(() => docs.forEach((d) => void backup(d)), 60_000);
})();
