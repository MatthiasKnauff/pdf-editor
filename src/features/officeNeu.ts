// Neue Office-Datei im Bauportal (Wunsch 07.12.2026): leer (Dokument, Tabelle, Präsentation, Zeichnung) oder aus einer Vorlage
// des Büros – dieselbe Auswahl wie „＋ Neu“ in „Dateien“ bzw. „Pläne & Dateien“. Angelegt wird im gewählten Ordner; nie überschrieben
// (gleicher Name bekommt „ (2)“). Auf dem Testserver legt das Bauportal nichts an.

import { json } from "./bauportal";
import { settings } from "../core/settings";
import { el, modal, toast } from "../ui/dialog";

interface Art { art: string; titel: string; name: string }
/** Vorlagen im Stil des Büros (nur das neue Bauportal): Brief, Protokoll … – je einmal mit Briefpapier und für vorgedrucktes Papier */
interface Buero { id: string; art: string; titel: string; name: string; briefpapier?: boolean }
interface Vorlage { name: string; art: string }

const base = () => settings().portalUrl.replace(/\/+$/, "");

/** Fragt Art bzw. Vorlage und Namen und legt die Datei an. Zurück: Pfad der neuen Datei – oder null (abgebrochen, Testserver). */
export async function officeNeu(projekt: string, ordner: string): Promise<string | null> {
  const { arten, vorlagen, buero = [] } = await json<{ arten: Art[]; vorlagen: Vorlage[]; buero?: Buero[] }>("GET", `${base()}/pdfeditor/konto/office/vorlagen`, undefined, settings().portalToken);
  let wahl: { art?: string; vorlage?: string; buero?: string; unterlegt?: boolean } = { art: arten[0]?.art ?? "docx" };
  const name = el("input", { type: "text", class: "on-name" }) as HTMLInputElement;
  const hinweis = el("span", { class: "on-hinweis" });
  const knoepfe: HTMLButtonElement[] = [];
  const knopf = (titel: string, w: typeof wahl) => {
    const b = el("button", { type: "button", class: "on-wahl" }, titel) as HTMLButtonElement;
    b.onclick = () => setzen(w);
    (b as HTMLButtonElement & { wahl?: typeof wahl }).wahl = w;
    knoepfe.push(b);
    return b;
  };
  const setzen = (w: typeof wahl) => {
    wahl = w;
    for (const b of knoepfe) {
      const bw = (b as HTMLButtonElement & { wahl?: typeof wahl }).wahl!;
      b.classList.toggle("an", bw.art === w.art && bw.vorlage === w.vorlage && bw.buero === w.buero && bw.unterlegt === w.unterlegt);
    }
    hinweis.textContent = w.vorlage ? "wie die Vorlage" : w.buero ? buero.find((x) => x.id === w.buero)?.name ?? "" : arten.find((a) => a.art === w.art)?.name ?? "";
  };
  const body = el("div", { class: "office-neu" },
    el("div", { class: "on-titel" }, "Leer"),
    el("div", { class: "on-reihe" }, ...arten.map((a) => knopf(a.titel, { art: a.art }))),
    ...(buero.length ? [
      el("div", { class: "on-titel" }, "Mit Briefpapier"),
      el("div", { class: "on-reihe" }, ...buero.filter((x) => x.briefpapier).map((x) => knopf(x.titel, { art: x.art, buero: x.id, unterlegt: true }))),
      el("div", { class: "on-titel", title: "ohne Bild – nur die Ränder des Briefbogens, zum Drucken auf vorgedrucktes Briefpapier" }, "Für vorgedrucktes Papier"),
      el("div", { class: "on-reihe" }, ...buero.filter((x) => x.briefpapier).map((x) => knopf(x.titel, { art: x.art, buero: x.id, unterlegt: false }))),
      el("div", { class: "on-titel" }, "Im Stil des Büros"),
      el("div", { class: "on-reihe" }, ...buero.filter((x) => !x.briefpapier).map((x) => knopf(x.titel, { art: x.art, buero: x.id, unterlegt: true }))),
    ] : []),
    ...(vorlagen.length ? [el("div", { class: "on-titel" }, "Vorlagen des Büros"), el("div", { class: "on-liste" }, ...vorlagen.map((v) => knopf(v.name, { vorlage: v.name })))] : []),
    el("label", { class: "on-feld" }, el("span", {}, "Name (leer: ", hinweis, ")"), name),
    el("div", { class: "on-ort" }, `Ordner: ${ordner || "oberste Ebene des Projektordners"}`));
  setzen(wahl);
  const ok = await modal({ title: "Neue Office-Datei", body, cancelValue: false, buttons: [{ label: "Abbrechen", value: false }, { label: "Anlegen", value: true, primary: true }] });
  if (!ok) return null;
  const r = await json<{ pfad: string; testserver: boolean }>("POST", `${base()}/pdfeditor/konto/office/neu`, { projekt, ordner, name: name.value.trim(), ...wahl }, settings().portalToken);
  if (r.testserver) {
    toast("Testserver: das Bauportal legt hier keine Dateien an", "info", 4000);
    return null;
  }
  return r.pfad;
}
