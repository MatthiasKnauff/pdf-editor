// Woher ein PDF kommt – ein Fenster für Öffnen, Zusammenfügen, Seiten einfügen und Planvergleich (Wunsch 04.12.2026):
// geöffnete Register, Pläne aus dem Bauportal (andere Stände desselben Plans zuerst, ältere Stände, alle Dateien des Projekts)
// oder wie bisher eine Datei vom Rechner. Ohne Verbindung zum Bauportal und ohne andere Register gleich der Dateidialog.

import type { Session } from "../core/session";
import { pickPdf, pickPdfs } from "../core/io";
import { el, modal } from "../ui/dialog";
import { icon } from "../ui/icons";
import { abschnitt, ordnerBaum, projektGewaehlt, projektPlaene, verloren, type Plan, type Stand } from "./portalPanel";
import { settings } from "../core/settings";

/** Ein geöffnetes Register (mit allen Änderungen, die dort schon gemacht sind) */
export interface OpenTab { name: string; session: Session }

export type Quelle = { tab: OpenTab } | { datei: string } | { pfad: string; name: string };

const dateiname = (pfad: string) => pfad.split("/").pop()!;

/**
 * Quellen wählen. mehrere: Klick hakt an und ab, sonst gilt eine; Doppelklick nimmt die Zeile (und schon angehakte) sofort.
 * aktuell: Name des Plans im aktiven Register – seine anderen Stände stehen oben, er selbst fehlt.
 */
export async function waehleQuellen(opt: { titel: string; knopf: string; mehrere?: boolean; tabs?: OpenTab[]; aktuell?: string }): Promise<Quelle[] | null> {
  const tabs = opt.tabs ?? [];
  if (!tabs.length && !projektGewaehlt()) return dateien(opt);
  const gewaehlt: { q: Quelle; row: HTMLElement }[] = [];
  let fertig: (() => void) | null = null;
  const schluessel = (q: Quelle) => ("tab" in q ? `t:${q.tab.session.name}` : "pfad" in q ? `p:${q.pfad}` : `d:${q.datei}`);
  const waehle = (q: Quelle, row: HTMLElement, nur: boolean) => {
    const i = gewaehlt.findIndex((x) => schluessel(x.q) === schluessel(q));
    if (nur || !opt.mehrere) {
      gewaehlt.splice(0).forEach((x) => x.row.classList.remove("sel"));
      gewaehlt.push({ q, row });
    } else if (i >= 0) gewaehlt.splice(i, 1);
    else gewaehlt.push({ q, row });
    rows.forEach((r) => r.classList.toggle("sel", gewaehlt.some((x) => x.row === r)));
  };
  const rows: HTMLElement[] = [];
  const zeile = (q: Quelle, row: HTMLElement) => {
    row.classList.add("cmp-pick");
    row.onclick = () => waehle(q, row, false);
    row.ondblclick = () => {
      if (!gewaehlt.some((x) => x.row === row)) waehle(q, row, !opt.mehrere);
      fertig?.();
    };
    rows.push(row);
    return row;
  };

  const list = el("div", { class: "cmp-pick-list" });
  if (tabs.length) {
    list.append(el("div", { class: "pt-section open" }, el("span", {}, "Geöffnete Register")));
    for (const t of tabs) list.append(zeile({ tab: t }, el("div", { class: "pt-row pdf" }, icon("fileText", 14), el("span", {}, t.name))));
  }
  if (projektGewaehlt()) {
    const portal = el("div", {}, el("div", { class: "side-hint" }, "Bauportal wird geladen …"));
    list.append(portal);
    void bauportal(portal, opt.aktuell ?? "", zeile);
  }
  const res = await modal<"ok" | "datei" | "abbrechen">({
    title: opt.titel,
    body: list,
    wide: true,
    buttons: [{ label: "Abbrechen", value: "abbrechen" }, { label: "Datei …", value: "datei" }, { label: opt.knopf, value: "ok", primary: true }],
    cancelValue: "abbrechen",
    validate: (v) => v !== "ok" || gewaehlt.length > 0,
    onOpen: (_root, close) => (fertig = () => close("ok")),
  });
  if (res === "abbrechen") return null;
  if (res === "datei") return dateien(opt);
  return gewaehlt.map((x) => x.q);
}

async function dateien(opt: { titel: string; mehrere?: boolean }): Promise<Quelle[] | null> {
  const p = opt.mehrere ? await pickPdfs(opt.titel) : [await pickPdf(opt.titel)].filter((x): x is string => !!x);
  return p.length ? p.map((datei) => ({ datei })) : null;
}

/** Pläne des gewählten Projekts: andere Stände des aktuellen Plans, Pläne mit ihren älteren Ständen, alle Dateien */
async function bauportal(host: HTMLElement, aktuell: string, zeile: (q: Quelle, row: HTMLElement) => HTMLElement) {
  let plaene: Plan[];
  try {
    plaene = (await projektPlaene()) ?? [];
  } catch (e) {
    host.replaceChildren(el("div", { class: "side-hint" }, verloren(e) ? "Bauportal: Verbindung getrennt" : `Bauportal: ${e instanceof Error ? e.message : String(e)}`));
    return;
  }
  host.replaceChildren();
  const stand = (p: Plan, st: Stand) =>
    zeile({ pfad: st.pfad, name: dateiname(st.pfad) }, el("div", { class: "pt-row pdf", title: st.pfad }, icon("fileText", 14), el("span", { class: "pt-nr" }, [p.nr, st.index ? `Index ${st.index}` : ""].filter(Boolean).join(" · ")), el("span", {}, p.titel)));
  // derselbe Plan wie im aktuellen Register: dessen andere Stände zuerst
  const nrIn = (p: Plan) => new RegExp(`(^|\\s)${p.nr.replace(/\./g, "\\.")}(\\s|$)`).test(aktuell);
  const anders = (st: Stand) => dateiname(st.pfad) !== aktuell;
  const gleich = plaene.filter(nrIn);
  if (gleich.length) {
    const k = abschnitt(host, "Bauportal – andere Stände dieses Plans", true);
    for (const p of gleich) for (const st of p.staende.filter(anders)) k.append(stand(p, st));
  }
  const rest = plaene.filter((p) => !nrIn(p));
  const k = abschnitt(host, gleich.length ? "Bauportal – weitere Pläne" : "Bauportal – aktuelle Pläne", true);
  if (!rest.length) k.append(el("div", { class: "side-hint" }, "Keine Pläne im Projektordner"));
  for (const p of rest) k.append(stand(p, p.staende[0]!));
  const alt = rest.flatMap((p) => p.staende.slice(1).map((st) => stand(p, st)));
  if (alt.length) abschnitt(host, `Bauportal – ältere Stände (${alt.length})`, false).append(...alt);
  const projekt = settings().portalProjekt;
  abschnitt(host, "Bauportal – alle Dateien", false, (kids) => void ordnerBaum(projekt, "", kids, (row, pfad) => void zeile({ pfad, name: dateiname(pfad) }, row)));
}
