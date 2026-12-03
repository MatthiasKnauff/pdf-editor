// Hilfe in der App (F1) und Übersicht der Tastenkürzel

import { el } from "../ui/dialog";

export const SHORTCUTS: [string, string][] = [
  ["Strg+O", "PDF öffnen"],
  ["Strg+S", "Speichern"],
  ["Strg+Umschalt+S", "Speichern unter"],
  ["Strg+P", "Drucken"],
  ["Strg+W", "Register schließen"],
  ["Strg+Tab / Strg+Umschalt+Tab", "Nächstes / vorheriges Register"],
  ["Strg+Z / Strg+Y", "Rückgängig / Wiederholen"],
  ["Strg+C / Strg+V", "Anmerkung kopieren / einfügen"],
  ["Strg+D", "Anmerkung duplizieren"],
  ["Entf", "Gewählte Anmerkung löschen"],
  ["Pfeiltasten (Umschalt: 10 px)", "Gewählte Anmerkung verschieben"],
  ["Strg+F, F3, Umschalt+F3", "Suchen, nächster / vorheriger Treffer"],
  ["Strg + Mausrad, Strg++ / Strg+−", "Zoomen"],
  ["Strg+0", "Ganze Seite"],
  ["Leertaste halten / mittlere Maustaste", "Ansicht verschieben"],
  ["Bild auf / Bild ab, Pos1 / Ende", "Seite blättern / erste / letzte Seite"],
  ["V", "Auswählen"],
  ["H", "Verschieben (Hand)"],
  ["E", "Text ändern"],
  ["T", "Textfeld"],
  ["M", "Länge messen"],
  ["Esc", "Werkzeug beenden / Auswahl aufheben"],
  ["F1", "Diese Hilfe"],
];

const sections: [string, string[]][] = [
  ["Erste Schritte", [
    "PDF öffnen: Datei → Öffnen, Strg+O oder Datei ins Fenster ziehen. Mehrere Dateien öffnen sich in eigenen Registern.",
    "Werkzeuge stehen im Menüband: Start (Ansicht), Kommentieren, Seiten, Plan, Werkzeuge. Rechtsklick öffnet passende Befehle.",
    "Alles lässt sich mit Strg+Z rückgängig machen. Ein „•“ im Register zeigt ungespeicherte Änderungen.",
  ]],
  ["Kommentieren", [
    "Anmerkungen (Textfeld, Formen, Stempel, Unterschrift, Markierungen) werden als echte PDF-Anmerkungen gespeichert – sie lassen sich in Acrobat und anderen Programmen weiter bearbeiten.",
    "Anmerkungen aus anderen Programmen werden beim Öffnen übernommen und sind hier bearbeitbar.",
    "Markieren, Unterstreichen, Durchstreichen: Text mit der Maus auswählen, dann Rechtsklick.",
    "Zum Weitergeben ohne Änderungsmöglichkeit: Datei → Exportieren → PDF mit eingebrannten Anmerkungen.",
  ]],
  ["Text ändern", [
    "Werkzeug „Text ändern“ (E), auf eine Zeile klicken, ändern, Enter.",
    "Der Text wird im Seiteninhalt geändert – möglichst in der Originalschrift, sonst in derselben oder einer ähnlichen Schrift aus Windows. Welche Schrift verwendet wurde, zeigt eine Meldung.",
  ]],
  ["Pläne messen", [
    "Register Plan: Maßstab der Seite wählen (z. B. 1:100) oder über eine bekannte Strecke kalibrieren.",
    "Länge: Strecke ziehen (Umschalt = waagerecht/senkrecht). Fläche: Eckpunkte klicken, Doppelklick oder Enter schließt.",
    "Planvergleich: aktuelle Seite mit einem anderen Planstand vergleichen – Rot nur im alten, Blau nur im neuen Stand.",
  ]],
  ["Drucken", [
    "Für Pläne „Tatsächliche Größe“ wählen: dann wird maßstabsgetreu gedruckt. Die Vorschau warnt, wenn das Papier zu klein ist.",
    "Hoch-/Querformat wird je Seite automatisch gewählt.",
  ]],
  ["Sicherheit", [
    "Kennwortschutz unter Datei → Informationen → Kennwortschutz (AES-256).",
    "Das Programm sichert offene Dokumente automatisch. Nach einem Absturz werden sie beim nächsten Start zur Wiederherstellung angeboten.",
  ]],
];

export function helpContent(): HTMLElement {
  const box = el("div", { class: "help" });
  for (const [title, items] of sections) {
    const ul = el("ul");
    for (const t of items) ul.append(el("li", {}, t));
    box.append(el("div", { class: "bs-card" }, el("h2", {}, title), ul));
  }
  const table = el("table", { class: "keys" });
  for (const [k, v] of SHORTCUTS) table.append(el("tr", {}, el("td", {}, el("kbd", {}, k)), el("td", {}, v)));
  box.append(el("div", { class: "bs-card" }, el("h2", {}, "Tastenkürzel"), table));
  return box;
}
