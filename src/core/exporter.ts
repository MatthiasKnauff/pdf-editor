// Schreibt den aktuellen Zustand (Seiten, Anmerkungen, Formular) in ein neues PDF.
// Läuft ohne Oberfläche und ohne PDFium, damit es vollständig testbar ist.

import {
  PDFDocument,
  PDFPage,
  StandardFonts,
  degrees,
  PDFName,
  PDFArray,
  PDFTextField,
  PDFCheckBox,
  PDFDropdown,
  PDFRadioGroup,
  PDFOptionList,
} from "pdf-lib";
import type { DocMeta, DocState, SourceFile } from "./types";
import { Fonts, writeAnnot } from "./annotations";

export class ExportError extends Error {}

export { uprightFrame, safeText } from "./annotations";

function fillForm(doc: PDFDocument, values: DocState["form"]) {
  const names = Object.keys(values);
  if (!names.length) return;
  const form = doc.getForm();
  for (const name of names) {
    const v = values[name];
    let field;
    try {
      field = form.getField(name);
    } catch {
      continue;
    }
    if (field instanceof PDFTextField) field.setText(String(v ?? ""));
    else if (field instanceof PDFCheckBox) (v ? field.check() : field.uncheck());
    else if (field instanceof PDFDropdown) field.select(String(v));
    else if (field instanceof PDFRadioGroup) field.select(String(v));
    else if (field instanceof PDFOptionList) field.select(String(v));
  }
}

/** Verweise auf alle Anmerkungen (inkl. Formular-Widgets) der Seiten */
function annotRefs(pages: PDFPage[]): Set<string> {
  const set = new Set<string>();
  for (const p of pages) {
    const arr = p.node.Annots();
    if (!arr) continue;
    for (let i = 0; i < arr.size(); i++) set.add(arr.get(i).toString());
  }
  return set;
}

/** Formularfelder entfernen, deren Widgets alle auf gelöschten Seiten lagen */
function dropOrphanFields(doc: PDFDocument, everywhere: Set<string>, kept: Set<string>) {
  let form;
  try {
    form = doc.getForm();
  } catch {
    return;
  }
  for (const field of form.getFields()) {
    const widgets = field.acroField.getWidgets();
    if (!widgets.length) continue;
    const alive = widgets.some((w) => {
      const ref = doc.context.getObjectRef(w.dict)?.toString();
      if (!ref) return true;
      // Widgets, die nie auf einer Seite lagen (versteckte Felder), bleiben
      return kept.has(ref) || !everywhere.has(ref);
    });
    if (!alive) {
      // form.removeField() sucht die (gelöschte) Seite und scheitert – darum direkt austragen
      const parent = field.acroField.getParent();
      if (parent) {
        const kids = parent.dict.lookup(PDFName.of("Kids"), PDFArray);
        const i = kids.asArray().findIndex((k) => k.toString() === field.ref.toString());
        if (i >= 0) kids.remove(i);
      } else form.acroForm.removeField(field.acroField);
      for (const w of widgets) {
        const ref = doc.context.getObjectRef(w.dict);
        if (ref) doc.context.delete(ref);
      }
      doc.context.delete(field.ref);
    }
  }
}

export interface ExportOptions {
  /** Anmerkungen weglassen (z. B. Drucken ohne Kommentare) */
  skipAnnots?: boolean;
  /** Anmerkungen in die Seiten einbrennen statt als bearbeitbare PDF-Anmerkungen */
  flatten?: boolean;
  /** Verfasser neuer Anmerkungen (Name aus den Einstellungen) */
  author?: string;
  /** Dokumenteigenschaften setzen */
  meta?: DocMeta;
}

/** Erzeugt das fertige PDF aus Quelldateien und Zustand */
export async function exportPdf(sources: SourceFile[], state: DocState, opts: ExportOptions = {}): Promise<Uint8Array> {
  let base: PDFDocument;
  try {
    base = sources[0] ? await PDFDocument.load(sources[0].bytes, { updateMetadata: false }) : await PDFDocument.create();
  } catch (e) {
    if (String(e).includes("encrypted")) {
      throw new ExportError("Das PDF ist verschlüsselt. Geänderte Fassungen können nur ohne Schutz gespeichert werden.");
    }
    throw new ExportError("Das PDF konnte nicht zum Speichern gelesen werden: " + String(e));
  }

  // Formular füllen, solange alle Seiten noch da sind
  try {
    fillForm(base, state.form);
  } catch (e) {
    throw new ExportError("Formular konnte nicht ausgefüllt werden: " + String(e));
  }

  const original = base.getPages();
  const allAnnots = annotRefs(original);
  const used = new Map<number, number>();
  for (const ref of state.pages) if (ref.src === 0) used.set(ref.index, (used.get(ref.index) ?? 0) + 1);

  // Mehrfach verwendete eigene Seiten vorab kopieren
  const extraCopies = new Map<number, PDFPage[]>();
  for (const [idx, n] of used) {
    if (n > 1) extraCopies.set(idx, await base.copyPages(base, new Array(n - 1).fill(idx)));
  }

  // Seiten anderer Dateien kopieren
  const foreign = new Map<number, PDFDocument>();
  const foreignPages = new Map<string, PDFPage[]>();
  for (const ref of state.pages) {
    if (ref.src <= 0) continue;
    if (!foreign.has(ref.src)) {
      const src = sources[ref.src];
      if (!src) throw new ExportError("Eingefügte Datei fehlt");
      try {
        foreign.set(ref.src, await PDFDocument.load(src.bytes, { updateMetadata: false }));
      } catch {
        throw new ExportError(`„${src.name}“ ist verschlüsselt oder beschädigt und kann nicht eingefügt werden.`);
      }
    }
  }
  for (const [srcIdx, fdoc] of foreign) {
    const wanted = state.pages.filter((r) => r.src === srcIdx);
    const copies = await base.copyPages(fdoc, wanted.map((r) => r.index));
    wanted.forEach((r, i) => {
      const k = `${srcIdx}:${r.index}`;
      foreignPages.set(k, [...(foreignPages.get(k) ?? []), copies[i]]);
    });
  }

  // alle Seiten aus dem Seitenbaum nehmen und in neuer Reihenfolge einsetzen
  for (let i = base.getPageCount() - 1; i >= 0; i--) base.removePage(i);

  const firstUse = new Set<number>();
  const finalPages: PDFPage[] = [];
  for (const ref of state.pages) {
    let page: PDFPage;
    if (ref.src === -1) {
      page = base.addPage([ref.size?.w ?? 595.28, ref.size?.h ?? 841.89]);
    } else {
      if (ref.src === 0) {
        if (!firstUse.has(ref.index)) {
          firstUse.add(ref.index);
          page = original[ref.index];
        } else {
          page = extraCopies.get(ref.index)!.shift()!;
        }
      } else {
        page = foreignPages.get(`${ref.src}:${ref.index}`)!.shift()!;
      }
      base.addPage(page);
    }
    const total = ((page.getRotation().angle + ref.rot) % 360 + 360) % 360;
    page.setRotation(degrees(total));
    finalPages.push(page);
  }

  dropOrphanFields(base, allAnnots, annotRefs(finalPages));

  // Formular-Darstellung aktualisieren (nach dem Umsortieren, Felder sind gefüllt)
  if (Object.keys(state.form).length) {
    try {
      const helv = await base.embedFont(StandardFonts.Helvetica);
      base.getForm().updateFieldAppearances(helv);
    } catch {
      /* Darstellung erzeugt der Betrachter dann selbst */
    }
  }

  if (!opts.skipAnnots) {
    const fonts = new Fonts(base);
    for (let i = 0; i < state.pages.length; i++) {
      const ref = state.pages[i];
      const list = state.annots[ref.id] ?? [];
      if (!list.length) continue;
      const page = finalPages[i];
      const viewAngle = page.getRotation().angle;
      for (const a of list) await writeAnnot(base, page, fonts, a, viewAngle, state.scales[ref.id], { flatten: opts.flatten, author: opts.author });
    }
  }

  // Formularfelder ohne NeedAppearances-Flag lassen Betrachter ggf. leer: Flag setzen
  if (Object.keys(state.form).length) {
    try {
      base.getForm().acroForm.dict.set(PDFName.of("NeedAppearances"), base.context.obj(true));
    } catch {
      /* kein Formular */
    }
  }

  const meta = opts.meta ?? state.meta;
  if (meta) {
    const m = meta;
    if (m.title !== undefined) base.setTitle(m.title);
    if (m.author !== undefined) base.setAuthor(m.author);
    if (m.subject !== undefined) base.setSubject(m.subject);
    if (m.keywords !== undefined) base.setKeywords(m.keywords.split(/[,;]\s*/).filter(Boolean));
  }
  base.setModificationDate(new Date());
  base.setProducer("Bauportal PDF-Editor (pdf-lib, PDFium)");

  return base.save({ useObjectStreams: true });
}
