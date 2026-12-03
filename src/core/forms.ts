// Formularfelder eines PDFs lesen (Position, Art, Startwert) – zum Ausfüllen direkt auf der Seite

import { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFOptionList} from "pdf-lib";
import type { FormValue, Rect } from "./types";

export type WidgetKind = "text" | "multiline" | "check" | "radio" | "select" | "list";

export interface FormWidget {
  name: string;
  kind: WidgetKind;
  /** Seitenindex in der Quelldatei 0 */
  pageIndex: number;
  rect: Rect;
  readOnly: boolean;
  initial: FormValue;
  options?: string[];
  /** bei Optionsfeldern: Wert dieses einzelnen Knopfs */
  exportValue?: string;
  maxLength?: number;
}

export async function readFormFields(bytes: Uint8Array): Promise<FormWidget[]> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    return []; // z. B. verschlüsselt: dann ohne Formular
  }
  const form = doc.getForm();
  const fields = form.getFields();
  if (!fields.length) return [];

  // Widget-Verweis -> Seitenindex
  const pageOf = new Map<string, number>();
  doc.getPages().forEach((p, i) => {
    const arr = p.node.Annots();
    if (!arr) return;
    for (let k = 0; k < arr.size(); k++) pageOf.set(arr.get(k).toString(), i);
  });

  const out: FormWidget[] = [];
  for (const f of fields) {
    const name = f.getName();
    const readOnly = f.isReadOnly();
    const widgets = f.acroField.getWidgets();
    widgets.forEach((w, wi) => {
      const ref = doc.context.getObjectRef(w.dict)?.toString();
      const pageIndex = ref !== undefined ? pageOf.get(ref) : undefined;
      if (pageIndex === undefined) return;
      const r = w.getRectangle();
      const rect = { x: r.x, y: r.y, w: r.width, h: r.height };
      const base = { name, pageIndex, rect, readOnly };
      if (f instanceof PDFTextField) {
        out.push({ ...base, kind: f.isMultiline() ? "multiline" : "text", initial: f.getText() ?? "", maxLength: f.getMaxLength() });
      } else if (f instanceof PDFCheckBox) {
        out.push({ ...base, kind: "check", initial: f.isChecked() });
      } else if (f instanceof PDFRadioGroup) {
        // Wert des Knopfs = Name seines „Ein“-Zustands
        const opts = f.getOptions();
        const on = w.getOnValue();
        const exportValue = opts.length === widgets.length ? opts[wi] : on ? on.decodeText() : String(wi);
        out.push({ ...base, kind: "radio", initial: f.getSelected() ?? "", exportValue, options: opts });
      } else if (f instanceof PDFDropdown) {
        out.push({ ...base, kind: "select", initial: f.getSelected()[0] ?? "", options: f.getOptions() });
      } else if (f instanceof PDFOptionList) {
        out.push({ ...base, kind: "list", initial: f.getSelected()[0] ?? "", options: f.getOptions() });
      }
    });
  }
  // Feldnamen mit unsichtbaren Widgets (Rechteck 0) überspringen
  return out.filter((w) => w.rect.w > 1 && w.rect.h > 1);
}
