// Zusammenarbeit an einem Plan aus dem Bauportal (Wunsch 04.12.2026): Randleiste mit allen, die mitskizzieren oder eingeladen sind
// (Stand: dabei · eingeladen · war dabei), Kolleg:innen gleich hier anwählen und einladen, Link für Kolleg:innen – damit geht es auch
// im Browser ohne den PDF-Editor (den freien Link für Partner:innen gibt es nicht mehr, Entscheidung 08.12.2026: das Bauportal teilt
// über das Partnerportal). Daten vom Bauportal (Adresse „runde“ der
// Planbeschreibung), alle 5 s nachgefragt, solange die Leiste offen ist. Neu gezeichnet werden nur „Wer mitmacht“ und die Links –
// die Auswahl zum Einladen bleibt stehen (Suchtext, Haken, Fokus).

import { el, toast } from "../ui/dialog";
import { icon } from "../ui/icons";
import { einladenAn, json, kollegen, type Plan } from "./bauportal";

interface Person { id: string; name: string; stand: "dabei" | "eingeladen" | "war dabei"; ich: boolean; farbe: string; gast: boolean; besitzer: boolean; von?: string }
interface Runde { leute: Person[]; link: string }

/** Link gekürzt: Rechner und Ende des Schlüssels – ganz steht er im Tooltip und wird kopiert */
export const kurz = (link: string) => {
  try {
    const u = new URL(link), p = u.pathname + u.search + u.hash;
    return `${u.host}${p.length > 22 ? `${p.slice(0, 7)}…${p.slice(-8)}` : p}`;
  } catch {
    return link.length > 40 ? `${link.slice(0, 18)}…${link.slice(-12)}` : link;
  }
};

export class RundePanel {
  readonly el = el("div", { class: "side-body runde" });
  private plan: Plan | null = null;
  private timer = 0;
  private sichtbar = false;
  // feste Teile: oben wer mitmacht, dann Einladen (bleibt stehen), dann die Links
  private oben = el("div");
  private wahl = el("div");
  private unten = el("div");
  private such = el("input", { type: "search", class: "side-search", placeholder: "Kolleg:innen suchen …" }) as HTMLInputElement;
  private an = new Set<string>();
  private alle: { id: string; name: string }[] = [];
  private dabei = new Set<string>();

  /** Plan des aktiven Registers (null: kein Plan aus dem Bauportal) */
  zeige(plan: Plan | null) {
    if (plan === this.plan) return;
    this.plan = plan;
    this.an.clear();
    this.alle = [];
    this.dabei.clear();
    this.such.value = "";
    this.oben.replaceChildren();
    this.unten.replaceChildren();
    this.wahl.replaceChildren();
    this.el.replaceChildren(this.oben, this.wahl, this.unten);
    if (plan?.einladen) void this.kollegenLaden(plan);
    void this.laden();
  }

  /** Leiste offen/zu: nur offen wird nachgefragt */
  offen(an: boolean) {
    this.sichtbar = an;
    clearInterval(this.timer);
    if (an) {
      void this.laden();
      this.timer = window.setInterval(() => void this.laden(), 5000);
    }
  }

  /** „Gemeinsam skizzieren“ im Menüband: gleich zum Suchfeld der Kolleg:innen */
  einladenFokus() {
    if (this.plan?.einladen) this.such.focus();
  }

  private async kollegenLaden(plan: Plan) {
    try {
      const k = await kollegen(plan);
      if (plan !== this.plan) return;
      this.alle = k;
      this.wahlBauen(plan);
    } catch (e) {
      if (plan === this.plan) this.wahl.replaceChildren(el("p", { class: "side-hint" }, `Kolleg:innen nicht erreichbar: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  /** Einladen: Suchfeld, Liste mit Haken, Knopf – einmal je Plan gebaut; beim Nachfragen ändert sich nur, wer schon dabei ist */
  private wahlBauen(plan: Plan) {
    const liste = el("div", { class: "runde-wahl" });
    const knopf = el("button", { class: "btn small primary" }, icon("users", 14), " Einladen") as HTMLButtonElement;
    const knopfText = () => {
      knopf.disabled = !this.an.size;
      knopf.lastChild!.textContent = this.an.size ? ` ${this.an.size === 1 ? "1 Person" : `${this.an.size} Personen`} einladen` : " Einladen";
    };
    const zeichne = () => {
      const w = this.such.value.toLowerCase().split(/\s+/).filter(Boolean);
      const L = this.alle.filter((k) => w.every((x) => k.name.toLowerCase().includes(x)));
      liste.replaceChildren(...L.map((k) => {
        const cb = el("input", { type: "checkbox" }) as HTMLInputElement;
        cb.checked = this.an.has(k.id);
        const zeile = el("label", { class: "runde-k" + (cb.checked ? " sel" : "") }, cb, el("span", { class: "runde-name" }, k.name));
        zeile.dataset.id = k.id;
        cb.onchange = () => {
          if (cb.checked) this.an.add(k.id);
          else this.an.delete(k.id);
          zeile.classList.toggle("sel", cb.checked);
          knopfText();
        };
        return zeile;
      }));
      if (!L.length) liste.append(el("div", { class: "side-hint" }, this.alle.length ? "Niemand gefunden" : "Niemand weiter im Projekt"));
      this.dabeiMarken(liste);
    };
    this.such.oninput = zeichne;
    knopf.onclick = async () => {
      const ids = [...this.an];
      knopf.disabled = true;
      try {
        const n = await einladenAn(plan, ids);
        toast(n === 1 ? "1 Person eingeladen – sie bekommt dieselbe Datei angezeigt" : `${n} Personen eingeladen – sie bekommen dieselbe Datei angezeigt`, "ok", 3500);
        this.an.clear();
        this.such.value = "";
        zeichne();
        void this.laden(true);
      } catch (e) {
        toast(`Einladen ging nicht: ${e instanceof Error ? e.message : String(e)}`, "error", 5000);
      }
      knopfText();
    };
    zeichne();
    knopfText();
    this.wahl.replaceChildren(el("div", { class: "runde-kopf" }, "Kolleg:innen einladen"), this.such, liste, el("div", { class: "runde-knoepfe" }, knopf));
  }

  /** Wer schon mitmacht oder eingeladen ist, steht in der Auswahl grau mit seinem Stand – an Ort und Stelle, ohne Neuzeichnen */
  private dabeiMarken(liste = this.wahl.querySelector<HTMLElement>(".runde-wahl")) {
    liste?.querySelectorAll<HTMLElement>(".runde-k").forEach((z) => z.classList.toggle("schon", this.dabei.has(z.dataset.id!)));
  }

  private async laden(immer = false) {
    const plan = this.plan;
    if (!plan) return void this.el.replaceChildren(el("p", { class: "side-hint" }, "Gemeinsam skizzieren geht bei Plänen aus dem Bauportal. Eigene Dateien teilst du über „Gemeinsam skizzieren“ im Register Start."));
    if (!plan.runde) return this.zeichnen(plan, null);
    if (!this.sichtbar && !immer) return;
    try {
      const r = await json<Runde>("GET", plan.runde);
      if (plan !== this.plan) return;
      this.zeichnen(plan, r);
    } catch (e) {
      if (plan === this.plan) this.oben.replaceChildren(el("p", { class: "side-hint" }, `Bauportal nicht erreichbar: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  private zeichnen(plan: Plan, r: Runde | null) {
    const kopf = (t: string) => el("div", { class: "runde-kopf" }, t);
    const kopieren = (text: string, was: string) => async () => {
      await navigator.clipboard.writeText(text);
      toast(`${was} kopiert`, "info", 1500);
    };
    if (!r) {
      this.oben.replaceChildren();
      this.unten.replaceChildren(el("p", { class: "side-hint" }, "Teilnehmerliste und Links kommen mit dem nächsten Stand dieses Bauportals."));
      return;
    }
    // wer mitmacht
    const liste = el("div", { class: "runde-liste" });
    for (const p of r.leute) {
      const zeichen = el("i", { class: "runde-punkt" + (p.stand === "dabei" ? " an" : "") });
      zeichen.style.setProperty("--f", p.farbe);
      const zusatz = [p.ich ? "du" : "", p.besitzer ? "hat begonnen" : "", p.gast ? "ohne Anmeldung" : "", p.von ? `von ${p.von}` : ""].filter(Boolean).join(" · ");
      liste.append(el("div", { class: "runde-zeile" }, zeichen, el("span", { class: "runde-name" }, p.name), el("span", { class: `runde-stand s-${p.stand.replace(" ", "-")}` }, p.stand),
        ...(zusatz ? [el("div", { class: "runde-zusatz" }, zusatz)] : [])));
    }
    this.oben.replaceChildren(kopf(`Wer mitmacht (${r.leute.length})`), liste);
    this.dabei = new Set(r.leute.map((p) => p.id));
    this.dabeiMarken();
    if (!plan.einladen) this.wahl.replaceChildren();

    // Links fürs Mitmachen im Browser
    const teile: Node[] = [kopf("Im Browser mitmachen")];
    const intern = el("button", { class: "btn small" }, icon("copy", 14), " Link für Kolleg:innen");
    intern.title = "Öffnet den Plan im Bauportal (mit Anmeldung) – mitskizzieren im Browser, ohne den Bauportal PDF-Editor";
    intern.onclick = kopieren(r.link, "Link für Kolleg:innen");
    teile.push(el("div", { class: "runde-knoepfe" }, intern), el("div", { class: "runde-link", title: r.link }, kurz(r.link)));
    this.unten.replaceChildren(...teile);
  }
}
