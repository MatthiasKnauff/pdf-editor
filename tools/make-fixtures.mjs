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

// Aufbau: Lesezeichen (direktes Ziel, benanntes Ziel, Sprungaktion), Ebenen, Anhang
{
  const { PDFName, PDFString, PDFOperator, PDFHexString } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ctx = doc.context;
  const pages = [1, 2, 3].map((n) => {
    const p = doc.addPage([400, 300]);
    p.drawText(`Seite ${n}`, { x: 20, y: 260, size: 18, font });
    return p;
  });
  // Ebenen
  const l1 = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Möblierung") }));
  const l2 = ctx.register(ctx.obj({ Type: "OCG", Name: PDFString.of("Bemassung") }));
  doc.catalog.set(PDFName.of("OCProperties"), ctx.obj({ OCGs: [l1, l2], D: { Order: [l1, l2], ON: [l1], OFF: [l2] } }));
  const p3 = pages[2];
  p3.node.Resources().set(PDFName.of("Properties"), ctx.obj({ L1: l1, L2: l2 }));
  p3.pushOperators(PDFOperator.of("BDC", [PDFName.of("OC"), PDFName.of("L1")]));
  p3.drawRectangle({ x: 50, y: 50, width: 100, height: 100, color: rgb(1, 0, 0) });
  p3.pushOperators(PDFOperator.of("EMC"));
  p3.pushOperators(PDFOperator.of("BDC", [PDFName.of("OC"), PDFName.of("L2")]));
  p3.drawRectangle({ x: 200, y: 50, width: 100, height: 100, color: rgb(0, 0, 1) });
  p3.pushOperators(PDFOperator.of("EMC"));
  // benanntes Ziel
  doc.catalog.set(PDFName.of("Names"), ctx.obj({ Dests: { Names: [PDFString.of("ziel2"), [pages[1].ref, PDFName.of("Fit")]] } }));
  // Lesezeichen
  const outlines = ctx.nextRef();
  const k1 = ctx.nextRef(), k1a = ctx.nextRef(), k2 = ctx.nextRef();
  ctx.assign(k1a, ctx.obj({ Title: PDFString.of("Abschnitt 1.1"), Parent: k1, Dest: PDFString.of("ziel2") }));
  ctx.assign(k1, ctx.obj({ Title: PDFHexString.fromText("Übersicht"), Parent: outlines, Dest: [pages[0].ref, PDFName.of("Fit")], First: k1a, Last: k1a, Count: 1, Next: k2 }));
  ctx.assign(k2, ctx.obj({ Title: PDFString.of("Plan"), Parent: outlines, Prev: k1, A: { S: "GoTo", D: [pages[2].ref, PDFName.of("Fit")] } }));
  ctx.assign(outlines, ctx.obj({ Type: "Outlines", First: k1, Last: k2, Count: 3 }));
  doc.catalog.set(PDFName.of("Outlines"), outlines);
  await doc.attach(new TextEncoder().encode("Hallo Anhang"), "notiz.txt", { mimeType: "text/plain", description: "Testnotiz" });
  writeFileSync("tests/fixtures/structure.pdf", await doc.save());
}
