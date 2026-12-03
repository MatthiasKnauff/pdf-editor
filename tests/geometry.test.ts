import { describe, it, expect } from "vitest";
import { polygonArea, polygonPerimeter, scaleFromRatio, scaleFromCalibration, lengthLabel, areaLabel, hitTest, moveAnnot, hasRect } from "../src/core/geometry";
import { History } from "../src/core/history";

describe("Messen", () => {
  it("Fläche und Umfang", () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }];
    expect(polygonArea(sq)).toBe(50);
    expect(polygonPerimeter(sq)).toBe(30);
  });
  it("Maßstab 1:100 – 1 cm auf Papier = 1 m", () => {
    const s = scaleFromRatio(100);
    const oneCmInPt = 72 / 2.54;
    expect(lengthLabel({ x: 0, y: 0 }, { x: oneCmInPt, y: 0 }, s)).toBe("1,00 m");
  });
  it("Kalibrieren aus bekannter Strecke", () => {
    const s = scaleFromCalibration(200, 5);
    expect(lengthLabel({ x: 0, y: 0 }, { x: 400, y: 0 }, s)).toBe("10,00 m");
    expect(areaLabel([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }], s)).toBe("1,00 m²  ·  U = 4,00 m");
  });
});

describe("Auswahl", () => {
  it("Linie treffen und verschieben", () => {
    const a = { id: "1", type: "line" as const, a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, color: "#000", width: 1 };
    expect(hitTest(a, { x: 50, y: 2 }, 2)).toBe(true);
    expect(hitTest(a, { x: 50, y: 20 }, 2)).toBe(false);
    const m = moveAnnot(a, 5, 5);
    expect(m.type === "line" && m.a).toEqual({ x: 5, y: 5 });
  });
});

describe("History", () => {
  it("rückgängig und wiederholen", () => {
    const h = new History(1);
    h.push(2);
    h.push(3);
    h.undo();
    expect(h.state).toBe(2);
    h.redo();
    expect(h.state).toBe(3);
    h.undo();
    h.push(9);
    expect(h.canRedo).toBe(false);
  });
});

describe("mehrzeilige Markierung", () => {
  it("verschiebt alle Zeilen und hat keinen Größen-Griff", () => {
    const a = { id: "h", type: "highlight" as const, rect: { x: 0, y: 0, w: 10, h: 20 }, quads: [{ x: 0, y: 10, w: 10, h: 10 }, { x: 0, y: 0, w: 5, h: 10 }], color: "#ff0" };
    const m = moveAnnot(a, 3, 4) as typeof a;
    expect(m.quads[1]).toEqual({ x: 3, y: 4, w: 5, h: 10 });
    expect(hasRect(a)).toBe(false);
  });
});
