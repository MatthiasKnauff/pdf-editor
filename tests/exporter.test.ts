import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray } from "pdf-lib";
import { exportPdf, uprightFrame } from "../src/core/exporter";
import type { DocState, SourceFile, PageRef, Annot } from "../src/core/types";
import { scaleFromRatio } from "../src/core/geometry";

const load = (n: string): SourceFile => ({ name: n, bytes: new Uint8Array(readFileSync(`tests/fixtures/${n}`)) });
const pg = (id: string, src: number, index: number, rot = 0, size?: { w: number; h: number }): PageRef => ({ id, src, index, rot, size });
const empty = (pages: PageRef[]): DocState => ({ pages, annots: {}, scales: {}, form: {} });

async function reopen(bytes: Uint8Array) {
  return PDFDocument.load(bytes);
}

describe("exportPdf – Seiten", () => {
  it("umsortieren, drehen, löschen, leere Seite", async () => {
    const src = [load("rotated.pdf")];
    const state = empty([pg("b", 0, 1, 90), pg("blank", -1, 0, 0, { w: 100, h: 50 }), pg("a", 0, 0, 90)]);
    const out = await reopen(await exportPdf(src, state));
    expect(out.getPageCount()).toBe(3);
    const [p0, p1, p2] = out.getPages();
    expect(p0.getSize()).toEqual({ width: 200, height: 100 });
    expect(p0.getRotation().angle).toBe(90);
    expect(p1.getSize()).toEqual({ width: 100, height: 50 });
    expect(p2.getRotation().angle).toBe(180); // 90 aus PDF + 90 vom Nutzer
  });

  it("Seite doppelt und Seiten aus zweiter Datei", async () => {
    const src = [load("rotated.pdf"), load("form.pdf")];
    const state = empty([pg("a", 0, 1), pg("b", 0, 1), pg("c", 1, 0)]);
    const out = await reopen(await exportPdf(src, state));
    expect(out.getPageCount()).toBe(3);
    expect(out.getPages()[2].getSize()).toEqual({ width: 400, height: 300 });
  });
});

describe("exportPdf – Formular", () => {
  it("füllt Textfeld und Ankreuzfeld", async () => {
    const state = empty([pg("a", 0, 0)]);
    state.form = { name: "Müller-Lüdenscheidt", einverstanden: true };
    const out = await reopen(await exportPdf([load("form.pdf")], state));
    const form = out.getForm();
    expect(form.getTextField("name").getText()).toBe("Müller-Lüdenscheidt");
    expect(form.getCheckBox("einverstanden").isChecked()).toBe(true);
  });

  it("entfernt Felder gelöschter Seiten", async () => {
    const src = [load("rotated.pdf"), load("form.pdf")];
    // Formular-PDF als Quelle 0, seine einzige Seite wird nicht übernommen
    const out = await reopen(await exportPdf([src[1], src[0]], empty([pg("x", 1, 0)])));
    expect(out.getForm().getFields().length).toBe(0);
  });
});

describe("exportPdf – Anmerkungen", () => {
  it("zeichnet alle Arten ohne Fehler, Kommentar als echte PDF-Anmerkung", async () => {
    const png1x1 =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const annots: Annot[] = [
      { id: "1", type: "ink", points: [{ x: 10, y: 10 }, { x: 20, y: 30 }, { x: 40, y: 10 }], color: "#e24b4a", width: 2 },
      { id: "2", type: "arrow", a: { x: 10, y: 10 }, b: { x: 100, y: 80 }, color: "#185fa5", width: 1.5 },
      { id: "3", type: "rect", rect: { x: 10, y: 10, w: 50, h: 20 }, color: "#000000", width: 1, fill: "#ffffff" },
      { id: "4", type: "ellipse", rect: { x: 10, y: 10, w: 50, h: 20 }, color: "#000000", width: 1 },
      { id: "5", type: "highlight", rect: { x: 10, y: 10, w: 50, h: 12 }, color: "#ffe066" },
      { id: "6", type: "text", pos: { x: 20, y: 50 }, text: "Zeile 1\nÄnderung ≈ 3 m²", size: 10, color: "#000000", angle: 0, font: "sans" },
      { id: "7", type: "note", pos: { x: 150, y: 90 }, text: "Bitte prüfen", color: "#fac775" },
      { id: "8", type: "image", rect: { x: 10, y: 10, w: 40, h: 20 }, dataUrl: png1x1, angle: 90 },
      { id: "9", type: "stamp", rect: { x: 100, y: 10, w: 80, h: 30 }, text: "GEPRÜFT", sub: "03.12.2026", color: "#3b6d11", angle: 0 },
      { id: "10", type: "textedit", rect: { x: 20, y: 46, w: 60, h: 14 }, text: "Neu", original: "Alt", start: 0, count: 3, size: 12, color: "#000000", angle: 0, font: "serif", bold: true },
      { id: "11", type: "measure", a: { x: 10, y: 90 }, b: { x: 190, y: 90 }, color: "#a32d2d" },
      { id: "12", type: "area", points: [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 40 }], color: "#185fa5" },
      { id: "13", type: "ocr", words: [{ text: "Gefunden", rect: { x: 10, y: 10, w: 40, h: 10 } }] },
    ];
    const state = empty([pg("a", 0, 1)]);
    state.annots = { a: annots };
    state.scales = { a: scaleFromRatio(100) };
    const out = await reopen(await exportPdf([load("rotated.pdf")], state));
    const page = out.getPages()[0];
    const list = page.node.lookup(PDFName.of("Annots"), PDFArray);
    const subtypes = list.asArray().map((r) => (out.context.lookup(r) as PDFDict).get(PDFName.of("Subtype"))?.toString());
    expect(subtypes).toContain("/Text");
  });
});

describe("uprightFrame", () => {
  it("90°: Breite liegt entlang der y-Achse", () => {
    expect(uprightFrame({ x: 10, y: 20, w: 30, h: 60 }, 90)).toEqual({ x: 40, y: 20, w: 60, h: 30, angle: 90 });
  });
});

import { readFormFields } from "../src/core/forms";
describe("readFormFields", () => {
  it("liest Felder mit Seite und Position", async () => {
    const w = await readFormFields(load("form.pdf").bytes);
    const name = w.find((x) => x.name === "name")!;
    expect(name.kind).toBe("text");
    expect(name.pageIndex).toBe(0);
    expect(Math.abs(name.rect.x - 50)).toBeLessThan(1);
    expect(Math.abs(name.rect.w - 200)).toBeLessThan(2);
    expect(w.find((x) => x.name === "einverstanden")!.kind).toBe("check");
  });
});
