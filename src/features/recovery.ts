// Absturzschutz: offene, geänderte Dokumente regelmäßig sichern und nach einem Absturz anbieten

import { invoke } from "@tauri-apps/api/core";
import type { Session } from "../core/session";
import type { DocState, SourceFile } from "../core/types";
import { joinPath, readFile, writeFile } from "../core/io";
import { settings } from "../core/settings";
import { el, modal } from "../ui/dialog";

interface Snapshot {
  version: 1;
  name: string;
  path: string | null;
  savedAt: string;
  sources: { name: string; file: string }[];
  state: DocState;
  hiddenLayers: string[];
}

export interface Guarded {
  /** fester Name des Sicherungsordners für dieses Register */
  key: string;
  session: Session;
}

const lastSaved = new Map<string, number>();
const sourcesWritten = new Map<string, Set<number>>();

/** Geschützte Dokumente nicht sichern (die Sicherung läge unverschlüsselt auf der Festplatte) */
function mayBackup(s: Session) {
  return s.isOpen && s.dirty && !s.protection && !s.readOnly;
}

export async function backup(d: Guarded, force = false) {
  const s = d.session;
  if (!mayBackup(s)) return;
  const every = settings().autosave * 60_000;
  if (!force && (every <= 0 || Date.now() - (lastSaved.get(d.key) ?? 0) < every)) return;
  lastSaved.set(d.key, Date.now());
  try {
    const dir = await invoke<string>("recovery_dir", { name: d.key });
    // Quelldateien nur einmal schreiben (ändern sich nicht)
    const done = sourcesWritten.get(d.key) ?? new Set<number>();
    for (let i = 0; i < s.sources.length; i++) {
      if (done.has(i)) continue;
      await writeFile(joinPath(dir, `quelle-${i}.pdf`), s.sources[i].bytes);
      done.add(i);
    }
    sourcesWritten.set(d.key, done);
    const snap: Snapshot = {
      version: 1,
      name: s.name,
      path: s.path,
      savedAt: new Date().toISOString(),
      sources: s.sources.map((src, i) => ({ name: src.name, file: `quelle-${i}.pdf` })),
      state: s.state,
      hiddenLayers: [...s.hiddenLayers],
    };
    await writeFile(joinPath(dir, "sicherung.json"), new TextEncoder().encode(JSON.stringify(snap)));
  } catch (e) {
    console.error("Sicherung fehlgeschlagen", e);
  }
}

/** Sicherung löschen (nach Speichern oder bewusstem Verwerfen) */
export async function discardBackup(key: string) {
  lastSaved.delete(key);
  sourcesWritten.delete(key);
  await invoke("recovery_remove", { name: key }).catch(() => undefined);
}

/** Beim Start: vorhandene Sicherungen anbieten. Liefert die wiederherzustellenden Stände */
export async function findBackups(): Promise<{ key: string; snap: Snapshot; dir: string }[]> {
  let keys: string[] = [];
  try {
    keys = await invoke<string[]>("recovery_list");
  } catch {
    return [];
  }
  const out = [];
  for (const key of keys) {
    try {
      const dir = await invoke<string>("recovery_dir", { name: key });
      const snap = JSON.parse(new TextDecoder().decode(await readFile(joinPath(dir, "sicherung.json")))) as Snapshot;
      if (snap.version === 1) out.push({ key, snap, dir });
    } catch {
      await discardBackup(key);
    }
  }
  return out;
}

export async function askRestore(found: { key: string; snap: Snapshot }[]): Promise<boolean> {
  const list = el("ul");
  for (const f of found) list.append(el("li", {}, `${f.snap.name} – gesichert ${new Date(f.snap.savedAt).toLocaleString("de-DE")}`));
  return modal({
    title: "Nicht gespeicherte Änderungen gefunden",
    body: el("div", {}, el("p", {}, "Das Programm wurde zuletzt nicht regulär beendet. Diese Dokumente hatten ungespeicherte Änderungen:"), list, el("p", { class: "muted" }, "Wiederhergestellte Dokumente sind noch nicht gespeichert – bitte anschließend speichern.")),
    buttons: [
      { label: "Verwerfen", value: false },
      { label: "Wiederherstellen", value: true, primary: true },
    ],
    cancelValue: false,
  });
}

export async function loadBackup(dir: string, snap: Snapshot): Promise<{ name: string; path: string | null; sources: SourceFile[]; state: DocState; hiddenLayers: string[] }> {
  const sources: SourceFile[] = [];
  for (const s of snap.sources) sources.push({ name: s.name, bytes: await readFile(joinPath(dir, s.file)) });
  return { name: snap.name, path: snap.path, sources, state: snap.state, hiddenLayers: snap.hiddenLayers };
}
