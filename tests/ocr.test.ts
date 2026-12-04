import { describe, expect, it, vi } from "vitest";
import { seitenLesen, zeilen } from "../src/features/ocrtext";

const speicher = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => speicher.get(k) ?? null, setItem: (k: string, v: string) => speicher.set(k, v) });
vi.stubGlobal("window", { setTimeout: (f: () => void) => (f(), 0) });
const { lernen, stufe } = await import("../src/features/woerter");

const w = (text: string, x: number, y: number, c?: number) => ({ text, rect: { x, y, w: 20, h: 8 }, c });

describe("Texterkennung", () => {
  it("liest Seitenangaben", () => {
    expect(seitenLesen("1-3, 5", 6)).toEqual([1, 2, 3, 5]);
    expect(seitenLesen("4;2", 6)).toEqual([2, 4]);
    expect(seitenLesen("0-2", 6)).toBeNull();
    expect(seitenLesen("7", 6)).toBeNull();
    expect(seitenLesen("a", 6)).toBeNull();
  });

  it("ordnet Wörter zu Zeilen", () => {
    // PDF-Raum: y wächst nach oben – „Zeile“ (y 30) steht über „Hallo Welt“ (y 10)
    expect(zeilen([w("Welt", 40, 11), w("Zeile", 0, 30), w("Hallo", 0, 10)])).toEqual(["Zeile", "Hallo Welt"]);
  });

  it("markiert unsichere Wörter", () => {
    expect(stufe(w("Wand", 0, 0))).toBeNull(); // ältere Erkennung ohne Sicherheit
    expect(stufe(w("Wand", 0, 0, 100))).toBeNull(); // bestätigt
    expect(stufe(w("Wqnd", 0, 0, 50))).toBe("rot");
    expect(stufe(w("Brüstung", 0, 0, 70))).toBe("rot"); // unbekannt und nicht sicher
    expect(stufe(w("Brüstung", 0, 0, 85))).toBe("orange");
    expect(stufe(w("Brüstung", 0, 0, 93))).toBeNull(); // sehr sicher: auch unbekannt in Ordnung
    lernen("Die Brüstung ist 90 cm hoch");
    expect(stufe(w("Brüstung,", 0, 0, 80))).toBeNull();
    expect(stufe(w("2,51", 0, 0, 65))).toBe("orange"); // Zahl: nur die Sicherheit zählt
    expect(stufe(w("OG", 0, 0, 90))).toBeNull();
  });
});

describe("Schrift beim Ändern erkannter Zeilen (04.12.2026)", () => {
  it("Größe aus den Wortkästen: Oberlängen und Unterlängen zählen", async () => {
    const { ocrSchrift } = await import("../src/features/ocrtext");
    // 20 pt Arial: Wort mit Großbuchstaben 0,72 × 20 = 14,4 hoch, mit Unterlänge 0,93 × 20 = 18,6 hoch und 4,2 tiefer
    const s = ocrSchrift([
      { text: "Gesellschaft", rect: { x: 0, y: 100, w: 80, h: 14.4 } },
      { text: "Architektur", rect: { x: 90, y: 100, w: 70, h: 14.4 } },
      { text: "gmbH", rect: { x: 170, y: 95.8, w: 40, h: 18.6 } },
    ]);
    expect(s.size).toBeCloseTo(20, 0);
    expect(s.grund).toBeCloseTo(100, 0);
  });
});
