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
