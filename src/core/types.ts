// Gemeinsame Datentypen. Alle Koordinaten von Anmerkungen liegen im
// PDF-Benutzerraum der (ungedrehten) Originalseite: Einheit Punkt (1/72 Zoll),
// Ursprung unten links, y nach oben. So passen sie direkt zu pdf-lib und
// bleiben beim Drehen/Umsortieren der Seiten unverändert.

export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type RGB = string; // "#rrggbb"

/** Eine Seite im Dokument. src = Index der Quelldatei, -1 = leere Seite. */
export interface PageRef {
  id: string;
  src: number;
  index: number;
  /** zusätzliche Drehung durch den Nutzer (0/90/180/270), zur Originaldrehung addiert */
  rot: number;
  /** nur für leere Seiten: Größe in Punkt */
  size?: { w: number; h: number };
}

interface AnnotBase {
  id: string;
  /** Verfasser (Name aus den Einstellungen oder aus dem PDF) */
  author?: string;
  /** Erstellt/zuletzt geändert (ISO-Datum) */
  created?: string;
  modified?: string;
  /** Skizzenstrich im Bauportal (nur solange das Dokument verbunden ist, wird nicht in die Datei gespeichert) */
  remote?: { id: string; own: boolean; by?: string };
}

export type FontFamily = "sans" | "serif" | "mono";

export type Annot = AnnotBase &
  (
    | { type: "ink"; points: Pt[]; color: RGB; width: number; marker?: boolean }
    | { type: "line" | "arrow"; a: Pt; b: Pt; color: RGB; width: number }
    | { type: "rect" | "ellipse"; rect: Rect; color: RGB; width: number; fill?: RGB }
    /** Änderungswolke um ein Rechteck */
    | { type: "cloud"; rect: Rect; color: RGB; width: number }
    /** Haken und Kreuz (Prüfzeichen), aufrecht zur Ansicht beim Setzen */
    | { type: "check" | "cross"; rect: Rect; color: RGB; width: number; angle: number }
    | {
        /** Textmarker, Unterstreichen, Durchstreichen; quads = einzelne Zeilen (sonst rect) */
        type: "highlight" | "underline" | "strike";
        rect: Rect;
        quads?: Rect[];
        color: RGB;
      }
    | {
        type: "text";
        pos: Pt; // Grundlinie der ersten Zeile, links
        text: string;
        size: number;
        color: RGB;
        angle: number; // Laufrichtung im PDF-Raum in Grad
        font: FontFamily;
        /** weiß abgedeckter Bereich darunter (geänderter Text auf gescannten Seiten) */
        cover?: Rect;
      }
    | { type: "note"; pos: Pt; text: string; color: RGB }
    | { type: "image"; rect: Rect; dataUrl: string; angle: number }
    | { type: "stamp"; rect: Rect; text: string; sub: string; color: RGB; angle: number }
    | {
        /** vorhandenen Text im Seiteninhalt ändern (über PDFium, Originalschrift wenn möglich) */
        type: "textedit";
        rect: Rect;
        text: string;
        original: string;
        /** Zeichenbereich auf der Originalseite */
        start: number;
        count: number;
        size: number;
        /** gewählte Farbe – ohne: Farbe des Originals */
        color?: RGB;
        angle: number;
        font: FontFamily;
        bold: boolean;
      }
    | { type: "measure"; a: Pt; b: Pt; color: RGB }
    | { type: "area"; points: Pt[]; color: RGB }
    | { type: "ocr"; words: OcrWord[] }
  );

export type AnnotType = Annot["type"];

export interface OcrWord {
  text: string;
  rect: Rect;
  /** Sicherheit der Erkennung 0–100 (100 = von Hand bestätigt); fehlt bei älteren Erkennungen */
  c?: number;
}

/** Maßstab einer Seite: wie viele Meter entspricht 1 PDF-Punkt */
export interface PageScale {
  metersPerPoint: number;
  label: string; // z. B. "1:100" oder "kalibriert"
}

export type FormValue = string | boolean;

/** Kompletter, rückgängig machbarer Zustand eines Dokuments */
export interface DocState {
  pages: PageRef[];
  annots: Record<string, Annot[]>; // je Seiten-ID
  scales: Record<string, PageScale>; // je Seiten-ID
  form: Record<string, FormValue>; // Feldname -> Wert (nur geänderte Felder)
  /** Dokumenteigenschaften (Titel, Autor, …), nur wenn geändert */
  meta?: DocMeta;
}

export interface DocMeta {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

export interface SourceFile {
  name: string;
  bytes: Uint8Array;
}
