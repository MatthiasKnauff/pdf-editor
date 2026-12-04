// Zusammenarbeit an einem Plan aus dem Bauportal (Wunsch 04.12.2026): Randleiste mit allen, die mitskizzieren oder eingeladen sind
// (Stand: dabei · eingeladen · war dabei), Einladen, Link für Kolleg:innen und freier Link ohne Anmeldung – damit geht es auch im Browser
// ohne den PDF-Editor. Daten vom Bauportal (Adresse „runde“ der Planbeschreibung), alle 5 s nachgefragt, solange die Leiste offen ist.

import { el, toast } from "../ui/dialog";
import { icon } from "../ui/icons";
import { einladen, json, type Plan } from "./bauportal";

interface Person { id: string; name: string; stand: "dabei" | "eingeladen" | "war dabei"; ich: boolean; farbe: string; gast: boolean; besitzer: boolean; von?: string }
interface FreierLink { id: string; ablauf: string; von: string }
/** freie: fehlt, wo das Bauportal (noch) keine freien Links aus dem Editor anbietet */
interface Runde { leute: Person[]; link: string; freie?: FreierLink[]; neu?: { link: string; bis: string } }

const tag = (iso: string) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.` : "");

export class RundePanel {
  readonly el = el("div", { class: "side-body runde" });
  private plan: Plan | null = null;
  private timer = 0;
  private sichtbar = false;

  /** Plan des aktiven Registers (null: kein Plan aus dem Bauportal) */
  zeige(plan: Plan | null) {
    if (plan === this.plan) return;
    this.plan = plan;
    this.el.replaceChildren();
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

  private async laden(neu?: "link" | { weg: string }, tage?: number) {
    const plan = this.plan;
    if (!plan) return void this.el.replaceChildren(el("p", { class: "side-hint" }, "Gemeinsam skizzieren geht bei Plänen aus dem Bauportal. Eigene Dateien teilst du über „Gemeinsam skizzieren“ im Register Start."));
    if (!plan.runde) return this.zeichnen(plan, null);
    if (!this.sichtbar && !neu) return;
    try {
      const r = neu === "link" ? await json<Runde>("POST", plan.runde, { tage }) : neu ? await json<Runde>("DELETE", plan.runde, { id: neu.weg }) : await json<Runde>("GET", plan.runde);
      if (plan !== this.plan) return;
      this.zeichnen(plan, r);
      if (r.neu) {
        await navigator.clipboard.writeText(r.neu.link).catch(() => undefined);
        toast(`Freier Link kopiert – gilt bis ${tag(r.neu.bis)}`, "ok", 4000);
      }
    } catch (e) {
      if (plan === this.plan) this.el.replaceChildren(el("p", { class: "side-hint" }, `Bauportal nicht erreichbar: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  private zeichnen(plan: Plan, r: Runde | null) {
    const kopf = (t: string) => el("div", { class: "runde-kopf" }, t);
    const teile: Node[] = [];
    // wer mitmacht
    if (r) {
      teile.push(kopf(`Wer mitmacht (${r.leute.length})`));
      const liste = el("div", { class: "runde-liste" });
      for (const p of r.leute) {
        const zeichen = el("i", { class: "runde-punkt" + (p.stand === "dabei" ? " an" : "") });
        zeichen.style.setProperty("--f", p.farbe);
        const zusatz = [p.ich ? "du" : "", p.besitzer ? "hat begonnen" : "", p.gast ? "ohne Anmeldung" : "", p.von ? `von ${p.von}` : ""].filter(Boolean).join(" · ");
        liste.append(el("div", { class: "runde-zeile" }, zeichen, el("span", { class: "runde-name" }, p.name), el("span", { class: `runde-stand s-${p.stand.replace(" ", "-")}` }, p.stand),
          ...(zusatz ? [el("div", { class: "runde-zusatz" }, zusatz)] : [])));
      }
      teile.push(liste);
    }
    // einladen
    if (plan.einladen) {
      const b = el("button", { class: "btn small primary" }, icon("users", 14), " Kolleg:innen einladen …");
      b.onclick = async () => {
        await einladen(plan);
        void this.laden();
      };
      teile.push(el("div", { class: "runde-knoepfe" }, b));
    }
    if (r) {
      // Link für Kolleg:innen (mit Anmeldung, im Browser)
      teile.push(kopf("Im Browser mitmachen"));
      const kopieren = (text: string, was: string) => async () => {
        await navigator.clipboard.writeText(text);
        toast(`${was} kopiert`, "info", 1500);
      };
      const intern = el("button", { class: "btn small" }, icon("copy", 14), " Link für Kolleg:innen");
      intern.title = "Öffnet den Plan im Bauportal (mit Anmeldung) – mitskizzieren im Browser, ohne PDF-Editor";
      intern.onclick = kopieren(r.link, "Link für Kolleg:innen");
      teile.push(el("div", { class: "runde-knoepfe" }, intern));
      // freier Link ohne Anmeldung
      if (r.freie) teile.push(el("div", { class: "side-hint" }, "Freier Link: ohne Anmeldung, nur für diesen Plan, jederzeit zurückziehbar – z. B. für Fachplaner:innen oder die Bauherrschaft."));
      const wahl = el("div", { class: "runde-knoepfe" });
      for (const t of [1, 7, 30]) {
        const k = el("button", { class: "btn small" }, `${t === 1 ? "1 Tag" : `${t} Tage`}`);
        k.title = `Freien Link erzeugen und kopieren (gilt ${t === 1 ? "einen Tag" : `${t} Tage`})`;
        k.onclick = () => void this.laden("link", t);
        wahl.append(k);
      }
      if (r.freie) teile.push(el("div", { class: "runde-zusatz" }, "Freien Link erzeugen, gültig:"), wahl);
      if (r.freie?.length) {
        const fl = el("div", { class: "runde-liste" });
        for (const f of r.freie) {
          const weg = el("button", { class: "link-btn", title: "Link zurückziehen – wer ihn hat, kommt nicht mehr hinein" }, "zurückziehen");
          weg.onclick = () => void this.laden({ weg: f.id });
          fl.append(el("div", { class: "runde-zeile" }, el("span", { class: "runde-name" }, `bis ${tag(f.ablauf)}${f.von ? ` · ${f.von}` : ""}`), weg));
        }
        teile.push(kopf(`Gültige freie Links (${r.freie.length})`), fl);
      }
    } else teile.push(el("p", { class: "side-hint" }, "Teilnehmerliste und freie Links kommen mit dem nächsten Stand dieses Bauportals."));
    this.el.replaceChildren(...teile);
  }
}
