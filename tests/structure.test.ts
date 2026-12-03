import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { readStructure, applyLayerVisibility } from "../src/core/structure";

const bytes = () => new Uint8Array(readFileSync("tests/fixtures/structure.pdf"));

describe("readStructure", () => {
  it("Lesezeichen mit direkten, benannten Zielen und Sprungaktionen", async () => {
    const s = await readStructure(bytes());
    expect(s.outline.map((o) => [o.title, o.page])).toEqual([["Übersicht", 0], ["Plan", 2]]);
    expect(s.outline[0].children.map((o) => [o.title, o.page])).toEqual([["Abschnitt 1.1", 1]]);
  });
  it("Ebenen mit Sichtbarkeit", async () => {
    const s = await readStructure(bytes());
    expect(s.layers.map((l) => [l.name, l.visible])).toEqual([["Möblierung", true], ["Bemassung", false]]);
  });
  it("Anhänge", async () => {
    const s = await readStructure(bytes());
    expect(s.attachments).toHaveLength(1);
    expect(s.attachments[0].name).toBe("notiz.txt");
    expect(s.attachments[0].description).toBe("Testnotiz");
    expect(new TextDecoder().decode(s.attachments[0].bytes)).toBe("Hallo Anhang");
  });
  it("Ebenen umschalten", async () => {
    const s = await readStructure(bytes());
    const hidden = new Set([s.layers[0].ref]);
    const out = await applyLayerVisibility(bytes(), hidden);
    const s2 = await readStructure(out);
    expect(s2.layers.map((l) => l.visible)).toEqual([false, true]);
  });
});
