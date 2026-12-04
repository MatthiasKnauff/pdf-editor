// Unterschrift: zeichnen, als Bild laden oder gespeicherte verwenden

import { el, modal, toast } from "../ui/dialog";
import { pickImage, readFile, dataUrlFromBytes } from "../core/io";

const KEY = "pdfeditor.signatures";

export interface ImageData_ {
  dataUrl: string;
  w: number;
  h: number;
}

function saved(): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

function store(list: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    toast("Unterschrift konnte nicht gemerkt werden", "error");
  }
}

export function imageSize(dataUrl: string): Promise<ImageData_> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ dataUrl, w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => reject(new Error("Bild konnte nicht gelesen werden"));
    img.src = dataUrl;
  });
}

/** Leere Ränder abschneiden, Hintergrund durchsichtig lassen */
function trim(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const d = ctx.getImageData(0, 0, width, height).data;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (d[(y * width + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const pad = 6;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad);
  y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext("2d")!.drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

/** Hintergrund durchsichtig (Wunsch 04.12.2026): helles Papier eines Scans oder Fotos wird weggenommen, der Strich bleibt –
 *  sehr hell = durchsichtig, darunter gleitend, dunkle Striche voll; danach leere Ränder ab. Schon Durchsichtiges ändert sich nicht. */
export async function freistellen(dataUrl: string): Promise<string> {
  const img = await new Promise<HTMLImageElement>((ok, nein) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => nein(new Error("Bild konnte nicht gelesen werden"));
    i.src = dataUrl;
  });
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0);
  const bild = g.getImageData(0, 0, c.width, c.height), d = bild.data;
  // Papierhelligkeit: das hellste Zehntel der Pixel (ein grauer Scan ist nicht weiß)
  const hell: number[] = [];
  let durch = 0;
  for (let i = 0; i < d.length; i += 4 * 7) {
    if (d[i + 3]! < 250) durch++;
    else hell.push(0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!);
  }
  if (durch > (d.length / 28) * 0.05 || !hell.length) return dataUrl;   // hat schon einen durchsichtigen Grund (gezeichnet, PNG)
  hell.sort((a, b) => a - b);
  const papier = hell[Math.floor(hell.length * 0.9)] ?? 255, strich = Math.min(papier - 40, papier * 0.7);
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
    const a = l >= papier - 12 ? 0 : l <= strich ? 1 : (papier - 12 - l) / (papier - 12 - strich);
    d[i + 3] = Math.round(d[i + 3]! * a);
  }
  g.putImageData(bild, 0, 0);
  return trim(c) ?? dataUrl;
}

export async function chooseSignature(): Promise<ImageData_ | null> {
  const list = saved();
  let result: string | null = null;

  // Zeichenfläche
  const pad = el("canvas", { class: "sig-pad", width: "1200", height: "400" });
  const ctx = pad.getContext("2d")!;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#0b2a6f";
  ctx.lineWidth = 6;
  let drawing = false;
  let last: { x: number; y: number } | null = null;
  const pos = (e: PointerEvent) => {
    const r = pad.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * pad.width, y: ((e.clientY - r.top) / r.height) * pad.height };
  };
  pad.addEventListener("pointerdown", (e) => {
    drawing = true;
    last = pos(e);
    pad.setPointerCapture(e.pointerId);
  });
  pad.addEventListener("pointermove", (e) => {
    if (!drawing || !last) return;
    const p = pos(e);
    // Druck des Stifts für natürlicheren Strich
    ctx.lineWidth = e.pressure && e.pointerType === "pen" ? 3 + e.pressure * 8 : 6;
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last = p;
  });
  pad.addEventListener("pointerup", () => (drawing = false));
  const clearBtn = el("button", { class: "btn" }, "Löschen");
  clearBtn.onclick = () => ctx.clearRect(0, 0, pad.width, pad.height);
  const colorSel = el("select", {});
  for (const [v, l] of [["#0b2a6f", "Blau"], ["#111111", "Schwarz"]]) colorSel.append(el("option", { value: v }, l));
  colorSel.onchange = () => (ctx.strokeStyle = colorSel.value);
  const remember = el("input", { type: "checkbox" }) as HTMLInputElement;
  remember.checked = true;

  const loadBtn = el("button", { class: "btn" }, "Bild laden …");
  const savedBox = el("div", { class: "sig-saved" });
  const renderSaved = () => {
    savedBox.replaceChildren();
    if (!list.length) savedBox.append(el("div", { class: "muted" }, "Noch keine gespeicherte Unterschrift."));
    list.forEach((url, i) => {
      const img = el("img", { src: url, alt: "Unterschrift" });
      const del = el("button", { class: "btn small", title: "Entfernen" }, "×");
      const item = el("div", { class: "sig-item" }, img, del);
      img.onclick = () => close?.(url);
      del.onclick = () => {
        list.splice(i, 1);
        store(list);
        renderSaved();
      };
      savedBox.append(item);
    });
  };
  renderSaved();

  let close: ((v: string | null) => void) | null = null;
  loadBtn.onclick = async () => {
    const path = await pickImage();
    if (!path) return;
    const bytes = await readFile(path);
    const mime = path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
    const frei = await freistellen(dataUrlFromBytes(bytes, mime));
    if (remember.checked && !list.includes(frei)) store([frei, ...list]);
    close?.(frei);
  };

  const body = el(
    "div",
    { class: "sig" },
    el("div", { class: "sig-title" }, "Gespeicherte Unterschriften"),
    savedBox,
    el("div", { class: "sig-title" }, "Neu zeichnen (Maus, Stift oder Finger)"),
    pad,
    el("div", { class: "row" }, clearBtn, el("label", {}, "Farbe ", colorSel), el("label", {}, remember, " merken"), el("span", { class: "spacer" }), loadBtn),
  );
  const v = await modal<string | null | "draw">({
    title: "Unterschrift",
    body,
    wide: true,
    buttons: [
      { label: "Abbrechen", value: null },
      { label: "Gezeichnete übernehmen", value: "draw", primary: true },
    ],
    cancelValue: null,
    onOpen: (_root, c) => (close = c as (v: string | null) => void),
  });
  if (v === "draw") {
    result = trim(pad);
    if (!result) {
      toast("Bitte zuerst unterschreiben", "info");
      return null;
    }
    if (remember.checked && !list.includes(result)) store([result, ...list]);
  } else {
    result = v ? await freistellen(v) : null;   // auch früher gemerkte mit weißem Grund
  }
  return result ? imageSize(result) : null;
}

export async function chooseImage(): Promise<ImageData_ | null> {
  const path = await pickImage();
  if (!path) return null;
  const bytes = await readFile(path);
  const mime = path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
  return imageSize(dataUrlFromBytes(bytes, mime));
}
