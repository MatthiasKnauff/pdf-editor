// Automatische Updates über GitHub-Releases (signiert, latest.json)

import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { el, modal, progress, toast } from "../ui/dialog";

/**
 * Nach einer neuen Version suchen und auf Wunsch installieren.
 * `manual`: vom Nutzer angestoßen – dann auch „kein Update“ und Fehler melden.
 * `unsaved`: Namen ungespeicherter Dokumente; vor der Installation muss gespeichert werden.
 */
let running = false;

export async function checkForUpdates(manual: boolean, unsaved: () => string[]) {
  if (running) return; // Suche oder Dialog läuft schon (z. B. regelmäßige Suche während der Rückfrage)
  running = true;
  try {
    await check_(manual, unsaved);
  } finally {
    running = false;
  }
}

async function check_(manual: boolean, unsaved: () => string[]) {
  let update: Update | null;
  try {
    update = await check();
  } catch (e) {
    if (manual) toast(`Suche nach Updates fehlgeschlagen: ${String(e)}`, "error", 5000);
    return;
  }
  if (!update) {
    if (manual) toast("Sie verwenden die neueste Version.", "info");
    return;
  }
  const notes = update.body?.trim();
  const ok = await modal({
    title: `Version ${update.version} ist verfügbar`,
    body: el(
      "div",
      {},
      el("p", {}, `Installiert ist Version ${update.currentVersion}. Das Update wird heruntergeladen, installiert und das Programm neu gestartet.`),
      notes ? el("pre", { class: "notes" }, notes) : "",
    ),
    buttons: [
      { label: "Später", value: false },
      { label: "Jetzt aktualisieren", value: true, primary: true },
    ],
    cancelValue: false,
  });
  if (!ok) return;
  const open = unsaved();
  if (open.length) {
    await modal({
      title: "Bitte zuerst speichern",
      body: el("p", {}, `Ungespeicherte Änderungen in: ${open.join(", ")}. Speichern Sie diese Dokumente und starten Sie das Update dann erneut (Datei › Hilfe).`),
      buttons: [{ label: "OK", value: true, primary: true }],
      cancelValue: true,
    });
    return;
  }
  const bar = progress("Update wird geladen", false);
  let total = 0;
  let done = 0;
  try {
    await update.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        done += ev.data.chunkLength;
        bar.set(done, total, total ? `${(done / 1048576).toFixed(1)} von ${(total / 1048576).toFixed(1)} MB` : `${(done / 1048576).toFixed(1)} MB`);
      } else bar.set(1, 1, "Wird installiert …");
    });
    await relaunch();
  } catch (e) {
    bar.close();
    toast(`Update fehlgeschlagen: ${String(e)}`, "error", 6000);
  }
}
