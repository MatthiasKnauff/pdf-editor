// Anbindung an die PDFium-Engine im Rust-Programm

import { invoke } from "@tauri-apps/api/core";
import type { BBox } from "./viewport";

export interface EnginePage {
  bbox: BBox;
  /** Drehung aus dem PDF selbst */
  rotate: number;
}

export interface EngineDoc {
  doc: number;
  pages: EnginePage[];
  encrypted: boolean;
  mayModify: boolean;
  mayPrint: boolean;
}

export interface TextRun {
  text: string;
  bbox: BBox;
  origin: [number, number];
  /** Anfang/Ende jedes Zeichens entlang der Laufrichtung */
  xs: [number, number][];
  size: number;
  font: string;
  bold: boolean;
  serif: boolean;
  mono: boolean;
  angle: number;
  /** Zeichenbereich auf der Seite (für Textänderungen) */
  start: number;
  count: number;
}

export interface TextEditReq {
  id: string;
  page: number;
  start: number;
  count: number;
  original: string;
  /** Zeilenumbrüche ergeben weitere Zeilen darunter */
  text: string;
  /** gewählte Farbe; ohne: Farbe des Originals */
  color?: string;
}

export interface TextEditResult {
  id: string;
  /** original = Originalschrift, system = gleiche Schrift aus Windows, similar/standard = ähnliche Schrift */
  how: "original" | "system" | "similar" | "standard" | "failed";
  font: string;
}

export class PasswordRequired extends Error {}

export async function openPdf(bytes: Uint8Array, password?: string): Promise<EngineDoc> {
  try {
    return await invoke<EngineDoc>("pdf_open", bytes, {
      headers: password ? { password: encodeURIComponent(password) } : {},
    });
  } catch (e) {
    if (String(e) === "PASSWORD") throw new PasswordRequired();
    throw new Error(String(e));
  }
}

export function closePdf(doc: number) {
  return invoke("pdf_close", { doc }).catch(() => undefined);
}

/** Ausschnitt (x, y, w, h) einer Seite in Gesamtgröße fullW × fullH als RGBA-Pixel */
export async function renderTile(
  doc: number,
  page: number,
  fullW: number,
  fullH: number,
  rot: number,
  x: number,
  y: number,
  w: number,
  h: number,
  print = false,
): Promise<ImageData> {
  const buf = await invoke<ArrayBuffer>("pdf_render", { doc, page, fullW, fullH, rot: Math.round(rot / 90) % 4, x, y, w, h, print });
  return new ImageData(new Uint8ClampedArray(buf), w, h);
}

export function pageText(doc: number, page: number): Promise<TextRun[]> {
  return invoke<TextRun[]>("pdf_text", { doc, page });
}

/** Kopie des Dokuments mit geänderten Texten öffnen. Liefert die neue Dokumentnummer */
export async function editText(doc: number, edits: TextEditReq[]): Promise<[number, TextEditResult[]]> {
  return invoke<[number, TextEditResult[]]>("pdf_edit_text", { doc, edits });
}

/** Dokument mit allen Textänderungen als PDF-Bytes */
export async function savePdf(doc: number): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("pdf_save", { doc }));
}

/** Kennwortschutz entfernen (Dokument wurde mit diesem Kennwort geöffnet) */
export async function unprotectPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("pdf_unprotect", bytes, { headers: { password: encodeURIComponent(password) } }));
}

export interface Protection {
  user: string;
  owner: string;
  print: boolean;
  copy: boolean;
  edit: boolean;
}

/** PDF mit Kennwort schützen (AES-256) */
export async function protectPdf(bytes: Uint8Array, p: Protection): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("pdf_protect", bytes, { headers: { protection: encodeURIComponent(JSON.stringify(p)) } }));
}
