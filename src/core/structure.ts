// Aufbau eines PDFs lesen: Lesezeichen, Ebenen (z. B. CAD-Layer), Dateianhänge.
// Außerdem: Ebenen für Anzeige/Druck aus- und einblenden.

import { PDFDocument, PDFDict, PDFArray, PDFName, PDFRef, PDFString, PDFHexString, PDFRawStream, PDFStream, decodePDFRawStream, PDFObject } from "pdf-lib";

export interface OutlineItem {
  title: string;
  /** Seitenindex in der Datei oder null (Ziel unbekannt) */
  page: number | null;
  children: OutlineItem[];
}

export interface Layer {
  /** Verweis auf die Ebene im PDF (z. B. "12 0 R") */
  ref: string;
  name: string;
  /** in der Datei voreingestellt sichtbar */
  visible: boolean;
}

export interface Attachment {
  name: string;
  description: string;
  size: number;
  bytes: Uint8Array;
}

export interface Structure {
  outline: OutlineItem[];
  layers: Layer[];
  attachments: Attachment[];
}

const txt = (o: PDFObject | undefined): string | undefined => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o instanceof PDFName ? o.decodeText() : undefined);

/** Namensbaum (Names-Dictionary) durchlaufen */
function walkNameTree(doc: PDFDocument, node: PDFDict | undefined, out: Map<string, PDFObject>, depth = 0) {
  if (!node || depth > 32) return;
  const names = node.lookup(PDFName.of("Names"));
  if (names instanceof PDFArray) {
    const a = names.asArray();
    for (let i = 0; i + 1 < a.length; i += 2) {
      const k = txt(doc.context.lookup(a[i]));
      if (k !== undefined) out.set(k, a[i + 1]);
    }
  }
  const kids = node.lookup(PDFName.of("Kids"));
  if (kids instanceof PDFArray) for (const k of kids.asArray()) walkNameTree(doc, doc.context.lookup(k) as PDFDict, out, depth + 1);
}

export async function readStructure(bytes: Uint8Array): Promise<Structure> {
  const out: Structure = { outline: [], layers: [], attachments: [] };
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    return out;
  }
  const cat = doc.catalog;
  const pageIndex = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i]));

  // ---- benannte Ziele ----
  const named = new Map<string, PDFObject>();
  const names = cat.lookup(PDFName.of("Names"));
  if (names instanceof PDFDict) {
    const dests = names.lookup(PDFName.of("Dests"));
    if (dests instanceof PDFDict) walkNameTree(doc, dests, named);
  }
  const oldDests = cat.lookup(PDFName.of("Dests"));
  if (oldDests instanceof PDFDict) for (const [k, v] of oldDests.entries()) named.set(k.decodeText(), v);

  const destPage = (d: PDFObject | undefined, depth = 0): number | null => {
    if (!d || depth > 4) return null;
    const v = d instanceof PDFRef ? doc.context.lookup(d) : d;
    if (v instanceof PDFArray) {
      const first = v.get(0);
      return first instanceof PDFRef ? pageIndex.get(first.toString()) ?? null : null;
    }
    if (v instanceof PDFDict) return destPage(v.get(PDFName.of("D")), depth + 1);
    const n = txt(v);
    return n !== undefined && named.has(n) ? destPage(named.get(n), depth + 1) : null;
  };

  // ---- Lesezeichen ----
  const readItems = (first: PDFObject | undefined, depth: number): OutlineItem[] => {
    const items: OutlineItem[] = [];
    let cur = first;
    let guard = 0;
    while (cur && guard++ < 5000 && depth < 20) {
      const d = doc.context.lookup(cur);
      if (!(d instanceof PDFDict)) break;
      let page = destPage(d.get(PDFName.of("Dest")));
      const action = d.lookup(PDFName.of("A"));
      if (page === null && action instanceof PDFDict && txt(action.get(PDFName.of("S"))) === "GoTo") page = destPage(action.get(PDFName.of("D")));
      items.push({ title: txt(d.lookup(PDFName.of("Title"))) ?? "", page, children: readItems(d.get(PDFName.of("First")), depth + 1) });
      cur = d.get(PDFName.of("Next"));
    }
    return items;
  };
  const outlines = cat.lookup(PDFName.of("Outlines"));
  if (outlines instanceof PDFDict) out.outline = readItems(outlines.get(PDFName.of("First")), 0);

  // ---- Ebenen ----
  const ocp = cat.lookup(PDFName.of("OCProperties"));
  if (ocp instanceof PDFDict) {
    const ocgs = ocp.lookup(PDFName.of("OCGs"));
    const d = ocp.lookup(PDFName.of("D"));
    const off = new Set<string>();
    let baseOff = false;
    if (d instanceof PDFDict) {
      baseOff = txt(d.get(PDFName.of("BaseState"))) === "OFF";
      const offArr = d.lookup(PDFName.of("OFF"));
      if (offArr instanceof PDFArray) for (const r of offArr.asArray()) off.add(r.toString());
      const onArr = d.lookup(PDFName.of("ON"));
      if (baseOff && onArr instanceof PDFArray) {
        const on = new Set(onArr.asArray().map(String));
        if (ocgs instanceof PDFArray) for (const r of ocgs.asArray()) if (!on.has(r.toString())) off.add(r.toString());
      }
    }
    if (ocgs instanceof PDFArray) {
      for (const r of ocgs.asArray()) {
        const g = doc.context.lookup(r);
        if (!(g instanceof PDFDict)) continue;
        out.layers.push({ ref: r.toString(), name: txt(g.lookup(PDFName.of("Name"))) ?? "Ebene", visible: !off.has(r.toString()) });
      }
    }
  }

  // ---- Anhänge ----
  if (names instanceof PDFDict) {
    const ef = names.lookup(PDFName.of("EmbeddedFiles"));
    if (ef instanceof PDFDict) {
      const files = new Map<string, PDFObject>();
      walkNameTree(doc, ef, files);
      for (const [key, spec] of files) {
        const fs = doc.context.lookup(spec);
        if (!(fs instanceof PDFDict)) continue;
        const efd = fs.lookup(PDFName.of("EF"));
        if (!(efd instanceof PDFDict)) continue;
        const stream = efd.lookup(PDFName.of("UF")) ?? efd.lookup(PDFName.of("F"));
        if (!(stream instanceof PDFStream)) continue;
        let data: Uint8Array;
        try {
          data = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents();
        } catch {
          continue;
        }
        const name = txt(fs.lookup(PDFName.of("UF"))) ?? txt(fs.lookup(PDFName.of("F"))) ?? key;
        out.attachments.push({ name, description: txt(fs.lookup(PDFName.of("Desc"))) ?? "", size: data.length, bytes: data });
      }
    }
  }
  return out;
}

/** Ebenen ausblenden: Standardansicht der Datei so setzen, dass nur diese Ebenen aus sind */
export async function applyLayerVisibility(bytes: Uint8Array, hidden: Set<string>): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ocp = doc.catalog.lookup(PDFName.of("OCProperties"));
  if (!(ocp instanceof PDFDict)) return bytes;
  const ocgs = ocp.lookup(PDFName.of("OCGs"));
  if (!(ocgs instanceof PDFArray)) return bytes;
  let d = ocp.lookup(PDFName.of("D"));
  if (!(d instanceof PDFDict)) {
    d = doc.context.obj({});
    ocp.set(PDFName.of("D"), d);
  }
  const all = ocgs.asArray();
  const dd = d as PDFDict;
  dd.set(PDFName.of("BaseState"), PDFName.of("ON"));
  dd.set(PDFName.of("ON"), doc.context.obj(all.filter((r) => !hidden.has(r.toString()))));
  dd.set(PDFName.of("OFF"), doc.context.obj(all.filter((r) => hidden.has(r.toString()))));
  return doc.save({ useObjectStreams: true });
}
