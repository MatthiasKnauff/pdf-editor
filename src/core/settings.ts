// Einstellungen des Programms (gespeichert im Benutzerprofil des Programms)

import { setMeasureUnit, type MeasureUnit } from "./geometry";

export interface CustomStamp {
  text: string;
  color: string;
}

export interface Settings {
  /** Name für Kommentare, Stempel und Unterschriften */
  name: string;
  /** Zoom beim Öffnen */
  zoom: "width" | "page" | "100";
  /** Einheit für Messungen */
  unit: MeasureUnit;
  /** beim Start nach Updates suchen */
  autoUpdate: boolean;
  /** automatische Sicherung alle n Minuten (0 = aus) */
  autosave: number;
  /** eigene Stempel zusätzlich zu den vorgegebenen */
  stamps: CustomStamp[];
  /** Datum unter Stempeln automatisch eintragen */
  stampDate: boolean;
  /** Bauportal: Adresse, Schlüssel dieses Editors (nach „Verbinden“) und als wer verbunden */
  portalUrl: string;
  portalToken: string;
  portalWer: string;
  /** zuletzt gewähltes Projekt im Bauportal */
  portalProjekt: string;
}

const KEY = "pdfeditor.settings";

const defaults: Settings = {
  name: "",
  zoom: "width",
  unit: "m",
  autoUpdate: true,
  autosave: 2,
  stamps: [],
  stampDate: true,
  portalUrl: "https://bauportal.knauff.info",
  portalToken: "",
  portalWer: "",
  portalProjekt: "",
};

let current: Settings = load();
const listeners = new Set<(s: Settings) => void>();

function load(): Settings {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return { ...defaults };
  }
}

export function settings(): Settings {
  return current;
}

export function saveSettings(next: Partial<Settings>) {
  current = { ...current, ...next };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* Speicher voll: Einstellung gilt nur bis zum Beenden */
  }
  apply();
  for (const l of listeners) l(current);
}

export function onSettings(l: (s: Settings) => void) {
  listeners.add(l);
}

function apply() {
  setMeasureUnit(current.unit);
}

/** Vorgabe für den Namen: Windows-Benutzer, falls noch keiner eingetragen ist */
export function initName(userName: string) {
  if (!current.name && userName) saveSettings({ name: userName });
}

apply();
