// Bauportal in der Seitenleiste (Wunsch 04.12.2026): mit dem Bauportal verbinden, Projekt wählen, alle Dateien des Projekts sehen,
// PDFs öffnen (Skizzen gehen wie beim Knopf im Bauportal hin und her) – und ein Hinweis, wenn jemand zum Skizzieren einlädt.
// Verbinden: Der Editor holt einen Vorgang, öffnet das Bauportal im Browser; dort bestätigt die angemeldete Person (Prüfzahl auf
// beiden Seiten). Der Schlüssel gilt 30 Tage ab der letzten Nutzung und lässt sich unter „Mein Konto“ im Bauportal trennen.

import { invoke } from "@tauri-apps/api/core";
import { huelleHaken } from "../core/huelle";
import { onSettings, saveSettings, settings } from "../core/settings";
import { PortalError, json, loadPlan } from "./bauportal";
import { istOffice } from "./officeTab";
import { officeNeu } from "./officeNeu";
import { showMenu } from "../ui/menu";
import { el, toast } from "../ui/dialog";
import { icon } from "../ui/icons";

export interface Projekt { id: string; nummer: string; name: string; archiviert: boolean }
interface Eintrag { name: string; ordner: boolean; groesse: number; geaendert: string }
interface Einladung { id: string; projekt: string; pfad: string; name: string; von: string; zeit: string }
export interface Stand { index: string; pfad: string; geaendert: string }
export interface Plan { nr: string; titel: string; gewerk: string; staende: Stand[] }

const base = () => settings().portalUrl.replace(/\/+$/, "");

/** Mit welchem Server der Editor spricht (Wunsch 05.12.2026): Rechnername der Adresse, Testserver erkennbar am „-test“ im Namen */
export function serverAnzeige(): { name: string; test: boolean; adresse: string } {
  const adresse = base();
  const name = new URL(adresse).host;   // die Adresse ist beim Verbinden auf https?:// geprüft
  return { name, test: /-test\b|test\./i.test(name), adresse };
}
export const serverSchild = () => { const s = serverAnzeige(); return el("span", { class: "server-schild" + (s.test ? " test" : ""), title: s.adresse }, s.test ? `Testserver · ${s.name}` : s.name); };
const token = () => settings().portalToken;

/** Pläne eines Projekts, je Plan der neueste Stand zuerst; ohne Verbindung oder Projekt null */
export async function projektPlaene(projekt = settings().portalProjekt): Promise<Plan[] | null> {
  if (!token() || !projekt) return null;
  return (await json<{ plaene: Plan[] }>("GET", `${base()}/pdfeditor/konto/plaene?projekt=${encodeURIComponent(projekt)}`, undefined, token())).plaene;
}

/** Verbunden und ein Projekt gewählt? (sonst gibt es nichts aus dem Bauportal zu wählen) */
export const projektGewaehlt = () => !!token() && !!settings().portalProjekt;

/** Schlüssel ungültig (getrennt oder abgelaufen): zurück auf „Verbinden“ */
export function verloren(e: unknown) {
  if (e instanceof PortalError && e.status === 401) {
    saveSettings({ portalToken: "", portalWer: "" });
    return true;
  }
  return false;
}

/** Inhalt eines Ordners im Projekt als Baum (Ordner klappen auf und laden erst dann); pdf: was eine PDF-Zeile tut */
/** Dateibaum eines Projekts; pdf/office: was ein Doppelklick auf eine PDF bzw. eine Word-/Excel-Datei tut; neu: Rechtsklick auf einen
 *  Ordner bietet „Neue Office-Datei …“ an (laden = den Ordner danach neu lesen) */
export async function ordnerBaum(projekt: string, pfad: string, host: HTMLElement, pdf: (row: HTMLElement, pfad: string) => void, office?: (row: HTMLElement, pfad: string) => void, neu?: (pfad: string, laden: () => void) => void) {
  const wait = el("div", { class: "side-hint" }, "Wird geladen …");
  host.append(wait);
  let list: Eintrag[];
  try {
    list = (await json<{ eintraege: Eintrag[] }>("GET", `${base()}/pdfeditor/konto/liste?projekt=${encodeURIComponent(projekt)}&pfad=${encodeURIComponent(pfad)}`, undefined, token())).eintraege;
  } catch (e) {
    wait.remove();
    if (!verloren(e)) host.append(el("div", { class: "side-hint" }, e instanceof Error ? e.message : String(e)));
    return;
  }
  wait.remove();
  list.sort((a, b) => Number(b.ordner) - Number(a.ordner) || a.name.localeCompare(b.name, "de", { numeric: true }));
  if (!list.length) host.append(el("div", { class: "side-hint" }, "Leer"));
  for (const x of list) {
    const path = pfad ? `${pfad}/${x.name}` : x.name;
    const isPdf = !x.ordner && /\.pdf$/i.test(x.name);
    const isOffice = !x.ordner && !!office && istOffice(x.name);
    const row = el("div", { class: "pt-row" + (x.ordner ? " dir" : isPdf ? " pdf" : isOffice ? " office" : " other"), title: isOffice ? `${path} – Doppelklick öffnet in Bauportal Office` : path }, icon(x.ordner ? "folderOpen" : isPdf || isOffice ? "fileText" : "files", 14), el("span", {}, x.name));
    host.append(row);
    if (x.ordner) {
      const kids = el("div", { class: "pt-kids hidden" });
      host.append(kids);
      let loaded = false;
      row.onclick = () => {
        ohneSprung(row, () => kids.classList.toggle("hidden"));
        row.classList.toggle("open", !kids.classList.contains("hidden"));
        if (!loaded) {
          loaded = true;
          void ordnerBaum(projekt, path, kids, pdf, office, neu);
        }
      };
      if (neu) row.oncontextmenu = (e) => {
        e.preventDefault();
        showMenu([{ label: "Neue Office-Datei …", icon: "fileText", run: () => neu(path, () => {
          loaded = true;
          kids.replaceChildren();
          kids.classList.remove("hidden");
          row.classList.add("open");
          void ordnerBaum(projekt, path, kids, pdf, office, neu);
        }) }], e.clientX, e.clientY);
      };
    } else if (isPdf) pdf(row, path);
    else if (isOffice) office!(row, path);
  }
}

/** Auf-/Zuklappen bewegt nichts (Video 05.12.2026): die angeklickte Zeile bleibt an ihrer Stelle. Wird die Liste beim Zuklappen
 *  kürzer als die Rollposition, rückte der Browser sonst alles nach – dafür bleibt unten so viel Platz frei, wie nötig ist; er
 *  schrumpft, sobald man nach oben rollt. */
function ohneSprung(zeile: HTMLElement, klappen: () => void) {
  let rb = zeile.parentElement;   // der Bereich, der rollt
  while (rb && !/auto|scroll/.test(getComputedStyle(rb).overflowY)) rb = rb.parentElement;
  if (!rb) return klappen();
  let platz = rb.querySelector<HTMLElement>(":scope > .pt-platz");
  if (!platz) {
    platz = el("div", { class: "pt-platz" });
    rb.append(platz);
  }
  if (!rb.dataset.platz) {
    rb.dataset.platz = "1";
    rb.addEventListener("scroll", () => {
      const p = rb.querySelector<HTMLElement>(":scope > .pt-platz");
      if (!p) return;
      // nur so viel Platz, wie die Rollposition noch braucht
      const h = p.offsetHeight, noetig = Math.max(0, rb.scrollTop + rb.clientHeight - (rb.scrollHeight - h));
      if (noetig < h) p.style.height = `${noetig}px`;
    });
  }
  const st = rb.scrollTop;
  klappen();
  // Inhalt bis zum Platz (scrollHeight hilft nicht: sie wird nie kleiner als der Bereich) – fehlt > 0: Liste kürzer als die Rollposition
  const bis = platz.getBoundingClientRect().top - rb.getBoundingClientRect().top + rb.scrollTop + parseFloat(getComputedStyle(rb).paddingBottom);
  const fehlt = st + rb.clientHeight - bis;
  platz.style.height = `${Math.max(0, fehlt)}px`;
  rb.scrollTop = st;
  if (rb.scrollTop < st) platz.style.height = `${platz.offsetHeight + st - rb.scrollTop}px`, rb.scrollTop = st;   // Abstände der Spalte
}

/** Abschnitt mit Kopfzeile zum Auf- und Zuklappen; der Inhalt kann beim ersten Aufklappen geladen werden */
const neuLadenVon = new WeakMap<HTMLElement, () => void>();
/** Abschnitt aufklappen und seinen Inhalt neu lesen (z. B. nach einer neuen Datei) */
export const abschnittNeuLaden = (kids: HTMLElement) => neuLadenVon.get(kids)?.();

/** Aufklappbarer Abschnitt; extra: Knopf rechts im Kopf (Klick darauf klappt nicht) */
export function abschnitt(host: HTMLElement, titel: string, offen: boolean, laden?: (kids: HTMLElement) => void, extra?: HTMLElement) {
  const kopf = el("div", { class: "pt-section" + (offen ? " open" : "") }, icon("chevronRight", 12), el("span", {}, titel), extra ?? "");
  extra?.addEventListener("click", (e) => e.stopPropagation());
  const kids = el("div", { class: "pt-section-kids" + (offen ? "" : " hidden") });
  host.append(kopf, kids);
  let geladen = offen;
  if (offen && laden) laden(kids);
  if (laden) neuLadenVon.set(kids, () => {
    geladen = true;
    kids.replaceChildren();
    kids.classList.remove("hidden");
    kopf.classList.add("open");
    laden(kids);
  });
  kopf.onclick = () => {
    ohneSprung(kopf, () => kids.classList.toggle("hidden"));
    kopf.classList.toggle("open", !kids.classList.contains("hidden"));
    if (!geladen && laden) laden(kids);
    geladen = true;
  };
  return kids;
}

/** Plan-Link einer Datei im Projektordner (derselbe Weg wie der Knopf im Bauportal) */
export async function planLink(projekt: string, pfad: string) {
  const r = await json<{ adresse: string }>("POST", `${base()}/pdfeditor/konto/oeffnen`, { projekt, pfad }, token());
  return `pdfeditor://open?u=${encodeURIComponent(r.adresse)}`;
}

/** Projekte, die man im Bauportal sehen darf (aktive zuerst) */
export async function projekte(): Promise<Projekt[]> {
  return (await json<{ projekte: Projekt[] }>("GET", `${base()}/pdfeditor/konto/projekte`, undefined, token())).projekte;
}

/** eigene Datei im Projekt teilen (Wunsch 04.12.2026): legt sie als Dokument ab, zurück kommt der Plan-Link wie beim Öffnen */
export async function teilen(projekt: string, name: string, pdf: Uint8Array, vorschau: string): Promise<string> {
  let bin = "";
  for (let i = 0; i < pdf.length; i += 0x8000) bin += String.fromCharCode(...pdf.subarray(i, i + 0x8000));
  const r = await json<{ adresse: string }>("POST", `${base()}/pdfeditor/konto/teilen`, { projekt, name, inhalt: btoa(bin), vorschau }, token());
  return `pdfeditor://open?u=${encodeURIComponent(r.adresse)}`;
}

/** PDF einer Datei aus dem gewählten Projekt (z. B. für den Planvergleich) */
export async function planPdf(pfad: string): Promise<Uint8Array> {
  return (await loadPlan(await planLink(settings().portalProjekt, pfad))).pdf;
}

export class PortalPanel {
  readonly el = el("div", { class: "side-body portal" });
  private projekte: Projekt[] = [];
  private polling = 0;
  private shown = new Set<string>();
  /** Stand der Verbindung, für den das Bild gerade gezeichnet ist (andere Einstellungen bauen es nicht neu) */
  private drawnFor: string | null = null;

  /** open: Plan-Link pdfeditor://open?u=… im Editor öffnen (derselbe Weg wie der Knopf im Bauportal) */
  /** „Alle Dateien“ des gezeigten Projekts aufklappen und neu lesen (Menüband: neue Office-Datei, „Aus dem Bauportal“) */
  private alleNeu: (() => void) | null = null;

  constructor(private open: (link: string) => Promise<void>, private office: (projekt: string, pfad: string) => Promise<void>) {
    window.addEventListener("portal-dateien", () => this.alleNeu?.());
    onSettings(() => {
      if (token() === this.drawnFor) return;
      this.render();
      void this.checkInvites();
    });
    this.render();
    window.setInterval(() => void this.checkInvites(), 20_000);
    void this.checkInvites();
  }

  private render() {
    clearInterval(this.polling);
    this.drawnFor = token();
    if (!token()) return this.renderConnect();
    void this.renderConnected();
  }

  // ---------- nicht verbunden ----------
  private renderConnect(note = "") {
    const url = el("input", { type: "url", class: "side-search", value: settings().portalUrl, title: "Adresse des Bauportals" }) as HTMLInputElement;
    const btn = el("button", { class: "btn primary" }, "Mit dem Bauportal verbinden");
    const msg = el("div", { class: "side-hint" }, note);
    btn.onclick = () => void this.connect(url.value.trim(), btn, msg);
    this.el.replaceChildren(
      el("p", { class: "side-hint" }, "Nach dem Verbinden siehst du hier deine Projekte und alle Dateien und wirst benachrichtigt, wenn dich jemand zum Skizzieren einlädt."),
      el("label", { class: "side-hint" }, "Adresse"),
      url,
      btn,
      msg,
    );
  }

  private async connect(url: string, btn: HTMLButtonElement, msg: HTMLElement) {
    if (!/^https?:\/\//i.test(url)) return void (msg.textContent = "Bitte die Adresse des Bauportals angeben (https://…).");
    saveSettings({ portalUrl: url });
    btn.disabled = true;
    try {
      const who = await invoke<string>("user_name").catch(() => "");
      const v = await json<{ code: string; pruefzahl: string; adresse: string }>("POST", `${base()}/pdfeditor/verbinden`, { name: who ? `Bauportal PDF-Editor (${who})` : "Bauportal PDF-Editor" });
      await huelleHaken.adresseOeffnen(v.adresse);
      const zahl = v.pruefzahl.replace(/(\d{3})(\d{3})/, "$1 $2");
      const cancel = el("button", { class: "btn small" }, "Abbrechen");
      cancel.onclick = () => this.render();
      this.el.replaceChildren(
        el("p", {}, "Das Bauportal hat sich geöffnet. Bitte dort anmelden und „Verbinden“ klicken."),
        el("p", {}, "Dort muss dieselbe Prüfzahl stehen:"),
        el("div", { class: "pruefzahl" }, zahl),
        cancel,
      );
      // auf die Bestätigung warten (höchstens 5 Minuten, so lange gilt der Vorgang)
      this.polling = window.setInterval(async () => {
        try {
          const r = await json<{ fertig: boolean; token?: string; wer?: string }>("GET", `${base()}/pdfeditor/verbinden/${encodeURIComponent(v.code)}`);
          if (!r.fertig) return;
          clearInterval(this.polling);
          saveSettings({ portalToken: r.token!, portalWer: r.wer ?? "" });
        } catch (e) {
          clearInterval(this.polling);
          this.renderConnect(e instanceof Error ? e.message : String(e));
        }
      }, 2000);
    } catch (e) {
      btn.disabled = false;
      msg.textContent = `Verbinden fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  // ---------- verbunden: Projekt wählen, Ordnerbaum ----------
  private async renderConnected() {
    const off = el("button", { class: "link-btn", title: "Verbindung dieses Editors zum Bauportal trennen" }, "Trennen");
    off.onclick = async () => {
      await json("DELETE", `${base()}/pdfeditor/konto`, undefined, token()).catch(() => undefined);
      saveSettings({ portalToken: "", portalWer: "" });
    };
    const head = el("div", { class: "portal-head" }, icon("portal", 14), el("span", {}, `Verbunden als ${settings().portalWer || "…"}`), off);
    const wo = el("div", { class: "portal-server" }, "Server: ", serverSchild());
    const select = el("select", { class: "side-search" }) as HTMLSelectElement;
    const tree = el("div", { class: "portal-tree" });
    this.el.replaceChildren(el("div", { class: "portal-kopf" }, head, wo), select, tree);
    try {
      await this.loadProjects();
    } catch (e) {
      if (verloren(e)) return;
      tree.replaceChildren(el("div", { class: "side-hint" }, `Bauportal nicht erreichbar: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    select.append(el("option", { value: "" }, "Projekt wählen …"));
    for (const p of this.projekte) select.append(el("option", { value: p.id }, [p.nummer, p.name].filter(Boolean).join(" · ") + (p.archiviert ? " (Archiv)" : "")));
    select.value = this.projekte.some((p) => p.id === settings().portalProjekt) ? settings().portalProjekt : "";
    const show = () => {
      tree.replaceChildren();
      if (select.value) void this.plans(select.value, tree);
    };
    select.onchange = () => {
      saveSettings({ portalProjekt: select.value });
      show();
    };
    show();
  }

  /** Erst der neueste Stand jedes Plans, dann ältere Stände, dann alle Dateien des Projektordners */
  private async plans(projekt: string, host: HTMLElement) {
    const wait = el("div", { class: "side-hint" }, "Wird geladen …");
    host.append(wait);
    let plaene: Plan[] = [];
    let fehler = "";
    try {
      plaene = (await projektPlaene(projekt)) ?? [];
    } catch (e) {
      if (verloren(e)) return;
      fehler = e instanceof Error ? e.message : String(e);
    }
    wait.remove();
    const stand = (p: Plan, s: Stand) => {
      const nr = [p.nr, s.index ? `Index ${s.index}` : ""].filter(Boolean).join(" · ");
      const row = el("div", { class: "pt-row pdf", title: s.pfad }, icon("fileText", 14), el("span", { class: "pt-nr" }, nr), el("span", {}, p.titel || ""));
      row.ondblclick = () => void this.openPlan(projekt, s.pfad);
      return row;
    };
    const aktuell = abschnitt(host, `Aktuelle Pläne (${plaene.length})`, true);
    if (fehler) aktuell.append(el("div", { class: "side-hint" }, fehler));
    else if (!plaene.length) aktuell.append(el("div", { class: "side-hint" }, "Keine Pläne im Projektordner"));
    for (const p of plaene) aktuell.append(stand(p, p.staende[0]!));
    const alt = plaene.flatMap((p) => p.staende.slice(1).map((s) => stand(p, s)));
    if (alt.length) abschnitt(host, `Ältere Stände (${alt.length})`, false).append(...alt);
    const pdf = (row: HTMLElement, p: string) => (row.ondblclick = () => void this.openPlan(projekt, p));
    const office = (row: HTMLElement, p: string) => (row.ondblclick = () => void this.office(projekt, p));
    // ＋ Neu (Wunsch 07.12.2026): im Kopf für die oberste Ebene, per Rechtsklick in jedem Ordner – danach gleich als Office-Reiter offen
    const neu = (pfad: string, laden: () => void) => void officeNeu(projekt, pfad).then(async (p) => {
      if (!p) return;
      laden();
      await this.office(projekt, p);
    }, (e) => toast(e instanceof Error ? e.message : String(e), "error", 6000));
    const plus = el("button", { type: "button", class: "pt-plus", title: "Neue Office-Datei (Dokument, Tabelle … oder aus einer Vorlage) – Rechtsklick auf einen Ordner legt sie dort an" }, "＋ Neu");
    const alle: HTMLElement = abschnitt(host, "Alle Dateien", false, (kids) => void ordnerBaum(projekt, "", kids, pdf, office, neu), plus);
    plus.onclick = () => neu("", () => abschnittNeuLaden(alle));
    this.alleNeu = () => abschnittNeuLaden(alle);
  }

  private async openPlan(projekt: string, pfad: string) {
    try {
      await this.open(await planLink(projekt, pfad));
    } catch (e) {
      if (!verloren(e)) throw e;
    }
  }

  private async loadProjects() {
    this.projekte = await projekte();
  }

  // ---------- Einladungen zum Skizzieren: kleines Hinweisfenster ----------
  private async checkInvites() {
    if (!token()) return;
    let list: Einladung[];
    try {
      if (!this.projekte.length) await this.loadProjects(); // für den Projektnamen im Hinweis
      list = (await json<{ einladungen: Einladung[] }>("GET", `${base()}/pdfeditor/konto/einladungen`, undefined, token())).einladungen;
    } catch (e) {
      verloren(e);
      return;
    }
    for (const x of list) if (!this.shown.has(x.id)) this.invite(x);
  }

  /** Einladung: die Datei geht gleich auf (Wunsch 04.12.2026 – „automatisch die gleiche Datei“), dazu ein kurzer Hinweis.
   *  Ältere als ein Tag (Editor war zu) nur mit Knopf, damit beim Start nicht viele Register auf einmal aufgehen. */
  private invite(x: Einladung) {
    this.shown.add(x.id);
    const p = this.projekte.find((q) => q.id === x.projekt);
    const frisch = Date.now() - Date.parse(x.zeit) < 24 * 3600_000;
    const later = el("button", { class: "btn small" }, frisch ? "OK" : "Später");
    const go = el("button", { class: "btn small primary" }, "Öffnen");
    const box = el(
      "div",
      { class: "portal-invite", role: "alert" },
      el("div", { class: "pi-title" }, icon("portal", 16), "Einladung zum Skizzieren"),
      el("div", {}, `${x.von || "Jemand"} lädt dich ein: `, el("b", {}, x.name || x.pfad.split("/").pop() || "Plan"), p ? ` (${[p.nummer, p.name].filter(Boolean).join(" · ")})` : "", frisch ? " – ist geöffnet." : ""),
      el("div", { class: "pi-btns" }, ...(frisch ? [later] : [later, go])),
    );
    let host = document.querySelector<HTMLElement>(".portal-invites");
    if (!host) {
      host = el("div", { class: "portal-invites" });
      document.body.append(host);
    }
    host.append(box);
    const oeffnen = async () => {
      await this.openPlan(x.projekt, x.pfad);
      await json("POST", `${base()}/pdfeditor/konto/einladungen/${encodeURIComponent(x.id)}/erledigt`, {}, token()).catch(() => undefined);
    };
    later.onclick = () => box.remove();
    go.onclick = () => (box.remove(), void oeffnen());
    if (frisch) {
      void oeffnen();
      window.setTimeout(() => box.remove(), 20_000);
    }
  }
}
