import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString } from "pdf-lib";
import { exportPdf } from "../src/core/exporter";
import { readAnnots, DATA_KEY } from "../src/core/annotations";
import type { Annot, DocState } from "../src/core/types";

const src = () => ({ name: "rotated.pdf", bytes: new Uint8Array(readFileSync("tests/fixtures/rotated.pdf")) });
const png1x1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const all: Annot[] = [
  { id: "a1", type: "ink", points: [{ x: 10, y: 10 }, { x: 20, y: 30 }], color: "#e03131", width: 2, author: "Matthias" },
  { id: "a2", type: "arrow", a: { x: 10, y: 10 }, b: { x: 100, y: 80 }, color: "#1971c2", width: 1.5 },
  { id: "a3", type: "rect", rect: { x: 10, y: 10, w: 50, h: 20 }, color: "#000000", width: 1, fill: "#ffffff" },
  { id: "a4", type: "highlight", rect: { x: 10, y: 10, w: 50, h: 24 }, quads: [{ x: 10, y: 22, w: 50, h: 12 }, { x: 10, y: 10, w: 30, h: 12 }], color: "#ffe066" },
  { id: "a5", type: "text", pos: { x: 20, y: 50 }, text: "Zeile 1\nÄnderung", size: 10, color: "#000000", angle: 0, font: "sans" },
  { id: "a6", type: "note", pos: { x: 150, y: 90 }, text: "Bitte prüfen", color: "#fcc419" },
  { id: "a7", type: "image", rect: { x: 10, y: 10, w: 40, h: 20 }, dataUrl: png1x1, angle: 0 },
  { id: "a8", type: "stamp", rect: { x: 100, y: 10, w: 80, h: 30 }, text: "GEPRÜFT", sub: "03.12.2026", color: "#2b8a3e", angle: 0 },
  { id: "a9", type: "measure", a: { x: 10, y: 90 }, b: { x: 190, y: 90 }, color: "#a32d2d" },
  { id: "a10", type: "area", points: [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 40 }], color: "#185fa5" },
  { id: "a11", type: "strike", rect: { x: 10, y: 60, w: 40, h: 10 }, color: "#c92a2a" },
];

function state(annots: Annot[]): DocState {
  return { pages: [{ id: "p", src: 0, index: 1, rot: 0 }], annots: { p: annots }, scales: {}, form: {} };
}

async function annotsOfPage(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.getPages()[0].node.Annots();
  return (arr?.asArray() ?? []).map((r) => doc.context.lookup(r) as PDFDict);
}

describe("echte PDF-Anmerkungen", () => {
  it("werden als Anmerkungen mit Darstellung gespeichert (in Acrobat bearbeitbar)", async () => {
    const out = await exportPdf([src()], state(all), { author: "Matthias Knauff" });
    const dicts = await annotsOfPage(out);
    const subtypes = dicts.map((d) => (d.get(PDFName.of("Subtype")) as PDFName).decodeText());
    expect(subtypes).toEqual(["Ink", "Line", "Square", "Highlight", "FreeText", "Text", "Stamp", "Stamp", "Line", "Polygon", "StrikeOut"]);
    // alles außer der Notiz hat eine eigene Darstellung
    expect(dicts.filter((d) => d.get(PDFName.of("AP"))).length).toBe(10);
    const t = dicts[1].lookup(PDFName.of("T")) as PDFHexString | PDFString;
    expect(t.decodeText()).toBe("Matthias Knauff");
    expect((dicts[0].lookup(PDFName.of("T")) as PDFHexString).decodeText()).toBe("Matthias");
    const hl = dicts[3].lookup(PDFName.of("QuadPoints")) as PDFArray;
    expect(hl.size()).toBe(16);
  });

  it("kommen beim Öffnen vollständig zurück und verschwinden aus dem Seiteninhalt", async () => {
    const out = await exportPdf([src()], state(all));
    const r = await readAnnots(out);
    const back = r.annots.get(0)!;
    expect(back.map((a) => a.id)).toEqual(all.map((a) => a.id));
    expect(back).toEqual(all.map((a) => ({ ...a })));
    expect(r.bytes).not.toBeNull();
    expect(await annotsOfPage(r.bytes!)).toHaveLength(0);
  });

  it("eingebrannt: keine Anmerkungen mehr, Inhalt in der Seite", async () => {
    const out = await exportPdf([src()], state(all), { flatten: true });
    expect(await annotsOfPage(out)).toHaveLength(0);
    const r = await readAnnots(out);
    expect(r.annots.size).toBe(0);
    expect(r.bytes).toBeNull();
  });
});

describe("fremde Anmerkungen (z. B. aus Acrobat)", () => {
  it("werden umgewandelt, Links bleiben unangetastet", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const ctx = doc.context;
    const add = (d: Record<string, unknown>) => page.node.addAnnot(ctx.register(ctx.obj({ Type: "Annot", ...d } as never)));
    add({ Subtype: "Square", Rect: [10, 10, 60, 40], C: [0, 0, 1], BS: { W: 2 }, T: PDFString.of("Acrobat-Nutzer") });
    add({ Subtype: "Highlight", Rect: [10, 100, 110, 112], C: [1, 1, 0], QuadPoints: [10, 112, 110, 112, 10, 100, 110, 100] });
    add({ Subtype: "FreeText", Rect: [10, 200, 150, 220], Contents: PDFString.of("Hallo"), DA: PDFString.of("/Helv 14 Tf 1 0 0 rg") });
    add({ Subtype: "Ink", Rect: [0, 0, 50, 50], C: [1, 0, 0], InkList: [[1, 1, 5, 5], [10, 10, 20, 20]] });
    add({ Subtype: "Line", Rect: [0, 0, 100, 100], C: [0, 0, 0], L: [10, 10, 90, 90], LE: ["None", "OpenArrow"] });
    add({ Subtype: "Link", Rect: [200, 200, 250, 220], A: { S: "URI", URI: PDFString.of("https://example.com") } });
    const bytes = await doc.save();

    const r = await readAnnots(bytes);
    const list = r.annots.get(0)!;
    expect(list.map((a) => a.type)).toEqual(["rect", "highlight", "text", "ink", "ink", "arrow"]);
    const sq = list[0] as Extract<Annot, { type: "rect" | "ellipse" }>;
    expect(sq.color).toBe("#0000ff");
    expect(sq.width).toBe(2);
    expect(sq.rect).toEqual({ x: 11, y: 11, w: 48, h: 28 });
    expect(sq.author).toBe("Acrobat-Nutzer");
    const ft = list[2] as Extract<Annot, { type: "text" }>;
    expect(ft.text).toBe("Hallo");
    expect(ft.size).toBe(14);
    expect(ft.color).toBe("#ff0000");
    // Link bleibt im PDF
    const rest = await annotsOfPage(r.bytes!);
    expect(rest.map((d) => (d.get(PDFName.of("Subtype")) as PDFName).decodeText())).toEqual(["Link"]);
    void DATA_KEY;
  });
});
