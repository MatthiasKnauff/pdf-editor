// Erzeugt Test-PDFs für Rust- und TypeScript-Tests
import { PDFDocument, StandardFonts, rgb, degrees } from "pdf-lib";
import { writeFileSync, mkdirSync } from "node:fs";

mkdirSync("tests/fixtures", { recursive: true });

// Seite mit Drehung 90° und verschobener Crop-Box
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([300, 200]);
  p.setCropBox(100, 50, 200, 150);
  p.setRotation(degrees(90));
  p.drawRectangle({ x: 110, y: 60, width: 20, height: 20, color: rgb(0, 0, 0) });
  p.drawText("Hallo Welt", { x: 150, y: 150, size: 12, font });
  const p2 = doc.addPage([200, 100]);
  p2.drawText("Zweite Seite", { x: 20, y: 50, size: 10, font });
  writeFileSync("tests/fixtures/rotated.pdf", await doc.save());
}

// Formular mit Textfeld und Ankreuzfeld
{
  const doc = await PDFDocument.create();
  const p = doc.addPage([400, 300]);
  const form = doc.getForm();
  const name = form.createTextField("name");
  name.addToPage(p, { x: 50, y: 200, width: 200, height: 24 });
  const ok = form.createCheckBox("einverstanden");
  ok.addToPage(p, { x: 50, y: 150, width: 16, height: 16 });
  writeFileSync("tests/fixtures/form.pdf", await doc.save());
}
console.log("Test-PDFs erzeugt");

// Eingebettete Teilschrift (wie aus Word): nur die benutzten Zeichen sind enthalten
{
  const fontkit = (await import("@pdf-lib/fontkit")).default;
  const { readFileSync } = await import("node:fs");
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const ttf = readFileSync("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf");
  const font = await doc.embedFont(ttf, { subset: true });
  const p = doc.addPage([300, 200]);
  p.drawText("Planstand Erdgeschoss", { x: 20, y: 150, size: 14, font, color: rgb(0.1, 0.2, 0.6) });
  p.drawText("Zweite Zeile bleibt", { x: 20, y: 120, size: 14, font });
  writeFileSync("tests/fixtures/subset.pdf", await doc.save());
}
