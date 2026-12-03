// Dateizugriff über das Rust-Programm (schnell, binär, ohne JSON-Umweg)

import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";

const PDF_FILTER = [{ name: "PDF-Dokumente", extensions: ["pdf"] }];
const IMAGE_FILTER = [{ name: "Bilder", extensions: ["png", "jpg", "jpeg"] }];

export async function readFile(path: string): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>("read_file", { path });
  return new Uint8Array(buf);
}

export async function writeFile(path: string, data: Uint8Array): Promise<void> {
  await invoke("write_file", data, { headers: { path: encodeURIComponent(path) } });
}

/** PDFs, mit denen das Programm gestartet wurde („Öffnen mit“, Doppelklick, mehrere Dateien) */
export async function startupFiles(): Promise<string[]> {
  return invoke<string[]>("startup_files");
}

export async function pickPdf(title = "PDF öffnen"): Promise<string | null> {
  const r = await open({ title, multiple: false, filters: PDF_FILTER });
  return typeof r === "string" ? r : null;
}

export async function pickPdfs(title: string): Promise<string[]> {
  const r = await open({ title, multiple: true, filters: PDF_FILTER });
  return Array.isArray(r) ? r : typeof r === "string" ? [r] : [];
}

export async function pickImage(): Promise<string | null> {
  const r = await open({ title: "Bild wählen", multiple: false, filters: IMAGE_FILTER });
  return typeof r === "string" ? r : null;
}

export async function pickFolder(title: string): Promise<string | null> {
  const r = await open({ title, directory: true });
  return typeof r === "string" ? r : null;
}

export async function pickSavePath(defaultName: string, kind: "pdf" | "png" = "pdf"): Promise<string | null> {
  const filters = kind === "pdf" ? PDF_FILTER : [{ name: "PNG-Bild", extensions: ["png"] }];
  return save({ title: "Speichern unter", defaultPath: defaultName, filters });
}

/** Speichern-Dialog ohne Dateityp-Filter (z. B. für Anhänge) */
export async function pickSavePathAny(defaultName: string): Promise<string | null> {
  return save({ title: "Speichern unter", defaultPath: defaultName });
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.replace(/[\\/]+$/, "") + sep + name;
}

export function dataUrlFromBytes(bytes: Uint8Array, mime: string): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return `data:${mime};base64,${btoa(bin)}`;
}
