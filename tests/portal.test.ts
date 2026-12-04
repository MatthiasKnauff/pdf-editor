import { describe, it, expect } from "vitest";
import { annotOf, anchorOf, pageOfAnchor, strokeFrame, strokeKey, strokeOf, type Form, type RemoteStroke } from "../src/core/portal";
import type { BBox } from "../src/core/viewport";

// Rechenweg des Bauportals (kern/skizze.ts, aufSeite) – als Gegenprobe: Tausendstel der Ansicht → PDF-Punkt
function aufSeite(p: [number, number], box: { x: number; y: number; breite: number; hoehe: number }, drehung: number): [number, number] {
  const r = ((drehung % 360) + 360) % 360, W = box.breite, H = box.hoehe;
  const s = (r === 90 || r === 270 ? H : W) / 1000, u = p[0] * s, v = p[1] * s;
  const [X, Y] = r === 90 ? [v, u] : r === 180 ? [W - u, v] : r === 270 ? [W - v, H - u] : [u, H - v];
  return [box.x + X, box.y + Y];
}

const remote = (form: Form, punkte: [number, number][], extra: Record<string, unknown> = {}): RemoteStroke => ({
  id: "s1", eigen: true, von: "Matthias", werte: { form, farbe: "#1d6fd6", punkte: JSON.stringify(punkte), ...extra },
});

describe("Bauportal-Striche", () => {
  const bbox: BBox = [20, 30, 615, 872]; // CropBox mit Versatz
  for (const rot of [0, 90, 180, 270]) {
    it(`Punkte wie im Bauportal (Drehung ${rot}°)`, () => {
      const vp = strokeFrame(bbox, rot);
      const a = annotOf(remote("stift", [[100, 200], [640, 30]]), vp)!;
      expect(a.type).toBe("ink");
      const box = { x: bbox[0], y: bbox[1], breite: bbox[2] - bbox[0], hoehe: bbox[3] - bbox[1] };
      if (a.type !== "ink") return;
      expect(a.points[0].x).toBeCloseTo(aufSeite([100, 200], box, rot)[0], 6);
      expect(a.points[0].y).toBeCloseTo(aufSeite([100, 200], box, rot)[1], 6);
      expect(a.points[1].x).toBeCloseTo(aufSeite([640, 30], box, rot)[0], 6);
    });

    it(`Hin und zurück für alle Formen (Drehung ${rot}°)`, () => {
      const vp = strokeFrame(bbox, rot);
      const faelle: [Form, [number, number][], Record<string, unknown>?][] = [
        ["stift", [[10, 10], [20, 30], [40, 35]]],
        ["marker", [[10, 10], [200, 15]]],
        ["pfeil", [[100, 100], [300, 250]]],
        ["rechteck", [[100, 100], [300, 250]]],
        ["kreis", [[50, 60], [120, 90]]],
        ["wolke", [[400, 500], [700, 650]]],
        ["haken", [[500, 500]]],
        ["kreuz", [[600, 300]]],
        ["text", [[80, 900]], { text: "Maß prüfen" }],
      ];
      for (const [form, punkte, extra] of faelle) {
        const a = annotOf(remote(form, punkte, extra), vp)!;
        expect(a, form).not.toBeNull();
        const s = strokeOf(a, vp)!;
        expect(s.form, form).toBe(form);
        expect(s.farbe).toBe("#1d6fd6");
        s.punkte.forEach((p, i) => {
          expect(p[0], `${form} x`).toBeCloseTo(punkte[i][0], 0);
          expect(p[1], `${form} y`).toBeCloseTo(punkte[i][1], 0);
        });
        if (form === "text") expect(s.text).toBe("Maß prüfen");
      }
    });
  }

  it("Fremde Striche sind gesperrt, eigene nicht", () => {
    const vp = strokeFrame(bbox, 0);
    const fremd = annotOf({ ...remote("stift", [[1, 1], [2, 2]]), eigen: false, von: "Bauherr" }, vp)!;
    expect(fremd.remote).toEqual({ id: "s1", own: false, by: "Bauherr" });
    expect(fremd.author).toBe("Bauherr");
  });

  it("Unbekanntes und Messungen gehen nicht hin und her", () => {
    const vp = strokeFrame(bbox, 0);
    expect(annotOf(remote("stift", []), vp)).toBeNull();
    expect(strokeOf({ id: "m", type: "measure", a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, color: "#000" }, vp)).toBeNull();
  });

  it("Fotos, Stempel und Unterschriften gehen als Bild hin und kommen gleich wieder (04.12.2026)", () => {
    const vp = strokeFrame(bbox, 0);
    const bild = { id: "b", type: "image" as const, rect: { x: 100, y: 100, w: 80, h: 40 }, dataUrl: "data:image/png;base64,QUJD", angle: 0 };
    expect(strokeOf(bild, vp)).toBeNull();   // ohne PNG nichts
    const s = strokeOf(bild, vp, "QUJD")!;
    expect(s.form).toBe("bild");
    expect(s.punkte).toHaveLength(2);
    const zurueck = annotOf({ ...remote("bild", s.punkte), werte: { ...remote("bild", s.punkte).werte, bild: "7" } }, vp, bild.dataUrl)!;
    expect(zurueck.type).toBe("image");
    expect(strokeKey(strokeOf(zurueck, vp, "QUJD")!)).toBe(strokeKey(s));   // eigenes Bild aus dem Bauportal: nicht noch einmal senden
    expect(strokeKey(s)).not.toContain("QUJD");
  });

  it("Seitenanker", () => {
    expect(anchorOf(0)).toBe("ziel:seite:1");
    expect(pageOfAnchor("ziel:seite:12")).toBe(11);
    expect(pageOfAnchor("ziel:abc")).toBeNull();
  });
});
