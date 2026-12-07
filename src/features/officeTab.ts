// Word, Excel & Co. aus dem Bauportal als eigener Reiter (Wunsch 05.12.2026): das Bauportal gibt Adresse und Schlüssel für
// Bauportal Office (Collabora) heraus, der Reiter zeigt den Editor darin – derselbe Weg wie „Öffnen“ in den Dateien des Bauportals.
// Gespeichert wird im Bauportal (die vorige Fassung legt es ab); auf dem Testserver und ohne Schreibrecht nur zum Ansehen.

import { json } from "./bauportal";
import { settings } from "../core/settings";
import { el } from "../ui/dialog";
import { icon } from "../ui/icons";

/** Endungen, die Bauportal Office öffnet (wie im Bauportal) */
export const OFFICE = /\.(docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|odg)$/i;
export const istOffice = (name: string) => OFFICE.test(name) && !/^[~.]/.test(name.split("/").pop() ?? "");

interface Oeffnen { url: string; token: string; ttl: number; schreiben: boolean; herkunft: string }

interface Reiter { key: string; name: string; host: HTMLElement; schreiben: boolean }

/** Die Office-Reiter neben den PDF-Registern: zeigen, zeichnen, schließen */
/** Größe der Office-Oberfläche wie im Browser: ab Werk 90 %, gemerkt auf diesem Gerät */
const GROESSE = "pdfeditor.officeGroesse";

export class OfficeReiter {
  readonly liste: Reiter[] = [];
  aktiv: Reiter | null = null;
  groesse = localStorage.getItem(GROESSE) === "1" ? 1 : 0.9;

  groesseUmschalten() {
    this.groesse = this.groesse === 1 ? 0.9 : 1;
    localStorage.setItem(GROESSE, String(this.groesse));
    for (const r of this.liste) (r.host.querySelector(".office-rahmen") as HTMLElement).style.zoom = String(this.groesse);
  }

  /** center: Fläche der Register; wechsel: nach jedem Wechsel (Register neu zeichnen, PDF-Ansicht aus/an) */
  constructor(private center: HTMLElement, private wechsel: () => void) {}

  async oeffnen(projekt: string, pfad: string) {
    const name = pfad.split("/").pop() ?? pfad, key = `${projekt}|${pfad}`;
    const da = this.liste.find((r) => r.key === key);
    if (da) return this.zeigen(da);
    const base = settings().portalUrl.replace(/\/+$/, "");
    const o = await json<Oeffnen>("POST", `${base}/pdfeditor/konto/office`, { projekt, pfad }, settings().portalToken);
    const ziel = `office-${Math.random().toString(36).slice(2)}`;
    const rahmen = el("iframe", { name: ziel, title: name, class: "office-rahmen", allow: "clipboard-read *; clipboard-write *; fullscreen" }) as HTMLIFrameElement;
    rahmen.style.zoom = String(this.groesse);
    const formular = el("form", { method: "post", target: ziel, action: o.url, hidden: "" },
      el("input", { type: "hidden", name: "access_token", value: o.token }), el("input", { type: "hidden", name: "access_token_ttl", value: String(o.ttl) })) as HTMLFormElement;
    const host = el("div", { class: "doc-host office-host hidden" }, rahmen, formular);
    this.center.append(host);
    const r: Reiter = { key, name, host, schreiben: o.schreiben };
    this.liste.push(r);
    // „Schließen“ im Editor (UI_Close) schließt den Reiter
    window.addEventListener("message", (e) => {
      if (e.source !== rahmen.contentWindow) return;
      try { if (JSON.parse(String(e.data)).MessageId === "UI_Close") this.schliessen(r); } catch { /* andere Nachrichten des Editors sind kein JSON */ }
    });
    formular.submit();
    this.zeigen(r);
  }

  zeigen(r: Reiter | null) {
    this.aktiv = r;
    for (const x of this.liste) x.host.classList.toggle("hidden", x !== r);
    this.wechsel();
  }

  /** ein PDF-Register kommt nach vorn: die Office-Reiter treten zurück (offen bleiben sie) */
  verbergen() {
    this.aktiv = null;
    for (const x of this.liste) x.host.classList.add("hidden");
  }

  schliessen(r: Reiter) {
    r.host.remove();
    this.liste.splice(this.liste.indexOf(r), 1);
    if (this.aktiv === r) this.zeigen(null);
    else this.wechsel();
  }

  /** die Reiter für die Reiterleiste */
  reiter(): HTMLElement[] {
    return this.liste.map((r) => {
      const zu = el("button", { class: "doc-tab-close", title: "Schließen" }, icon("close", 14));
      const t = el("div", { class: "doc-tab office" + (r === this.aktiv ? " active" : ""), role: "tab", title: r.schreiben ? `${r.name} – Bauportal Office` : `${r.name} – Bauportal Office, nur ansehen` },
        icon("fileText", 14), el("span", { class: "doc-tab-name" }, r.name), zu);
      t.addEventListener("click", () => this.zeigen(r));
      t.addEventListener("auxclick", (e) => e.button === 1 && this.schliessen(r));
      zu.addEventListener("click", (e) => { e.stopPropagation(); this.schliessen(r); });
      return t;
    });
  }
}
