// Demo-PDF zum Ausprobieren: Brief, Grundriss (A3 quer), Formular
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { writeFileSync } from "node:fs";

const doc = await PDFDocument.create();
const helv = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);

// Seite 1: Brief
const p1 = doc.addPage([595.28, 841.89]);
p1.drawText("GK3 Gesellschaft für Architektur und Sachverständigung mbH", { x: 60, y: 780, size: 10, font: bold });
p1.drawText("Bauvorhaben: Erweiterung Tierheim Essen", { x: 60, y: 700, size: 14, font: bold });
const lines = [
  "Sehr geehrte Damen und Herren,",
  "",
  "anbei erhalten Sie den aktuellen Planstand des Grundrisses Erdgeschoss.",
  "Bitte prüfen Sie die Maße der Hundeboxen und geben Sie uns bis zum",
  "15.12.2026 eine kurze Rückmeldung.",
  "",
  "Mit freundlichen Grüßen",
];
lines.forEach((l, i) => p1.drawText(l, { x: 60, y: 660 - i * 16, size: 11, font: helv }));

// Seite 2: Grundriss im Maßstab 1:100 auf A3 quer
const p2 = doc.addPage([1190.55, 841.89]);
const mm = 72 / 25.4;
const m = (v) => (v * 1000 * mm) / 100; // Meter in 1:100
const ox = 120, oy = 160;
const wall = (x, y, w, h) => p2.drawRectangle({ x: ox + m(x), y: oy + m(y), width: m(w), height: m(h), color: rgb(0.15, 0.15, 0.15) });
wall(0, 0, 24, 0.3); wall(0, 14.7, 24, 0.3); wall(0, 0, 0.3, 15); wall(23.7, 0, 0.3, 15);
wall(10, 0, 0.2, 15); wall(10, 7.5, 13.7, 0.2);
for (let i = 1; i < 5; i++) wall(10 + i * 2.75, 0.3, 0.1, 4);
p2.drawText("Hundeboxen", { x: ox + m(14), y: oy + m(5), size: 12, font: helv });
p2.drawText("Büro / Aufenthalt", { x: ox + m(3), y: oy + m(7), size: 12, font: helv });
p2.drawText("Katzenhaus", { x: ox + m(15), y: oy + m(11), size: 12, font: helv });
p2.drawText("Grundriss EG  M 1:100", { x: 900, y: 60, size: 14, font: bold });
p2.drawLine({ start: { x: ox, y: oy - 30 }, end: { x: ox + m(24), y: oy - 30 }, thickness: 0.6 });
p2.drawText("24,00", { x: ox + m(12) - 14, y: oy - 26, size: 9, font: helv });

// Seite 3: Formular
const p3 = doc.addPage([595.28, 841.89]);
p3.drawText("Abnahmeprotokoll", { x: 60, y: 770, size: 18, font: bold });
p3.drawText("Name:", { x: 60, y: 706, size: 11, font: helv });
p3.drawText("Datum:", { x: 60, y: 666, size: 11, font: helv });
p3.drawText("Mängelfrei:", { x: 60, y: 626, size: 11, font: helv });
const form = doc.getForm();
const n = form.createTextField("name"); n.addToPage(p3, { x: 140, y: 700, width: 260, height: 22 });
const d = form.createTextField("datum"); d.addToPage(p3, { x: 140, y: 660, width: 120, height: 22 });
const c = form.createCheckBox("maengelfrei"); c.addToPage(p3, { x: 140, y: 622, width: 16, height: 16 });
writeFileSync("tests/fixtures/demo.pdf", await doc.save());
console.log("demo.pdf erzeugt");
