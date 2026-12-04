// Planvergleich: zwei Planstände übereinanderlegen, Unterschiede farbig

import type { Session } from "../core/session";
import type { PageRef } from "../core/types";
import { baseName, readFile, pickSavePath, writeFile } from "../core/io";
import { closePdf, openPdf, renderTile, PasswordRequired } from "../core/engine";
import { PageViewport } from "../core/viewport";
import { el, modal, progress, promptBox, toast } from "../ui/dialog";
import { planPdf } from "./portalPanel";
import { waehleQuellen, type OpenTab } from "./quelle";

const MAX_SIDE = 5000;

/** Pixel zweier Stände verrechnen: nur alt = rot, nur neu = blau, beide = dunkel */
export function composeDiff(a: Uint8ClampedArray, b: Uint8ClampedArray, out: Uint8ClampedArray, bw: number, w: number, h: number, dx: number, dy: number) {
  for (let y = 0; y < h; y++) {
    const by = y - dy;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const ia = 255 - (a[i] * 0.3 + a[i + 1] * 0.59 + a[i + 2] * 0.11);
      const bx = x - dx;
      let ib = 0;
      if (bx >= 0 && bx < bw && by >= 0 && by < h) {
        const j = (by * bw + bx) * 4;
        ib = 255 - (b[j] * 0.3 + b[j + 1] * 0.59 + b[j + 2] * 0.11);
      }
      out[i] = 255 - ib;
      out[i + 1] = 255 - Math.max(ia, ib);
      out[i + 2] = 255 - ia;
      out[i + 3] = 255;
    }
  }
}

async function renderFull(doc: number, page: number, vp: PageViewport, rot: number): Promise<ImageData> {
  const W = Math.round(vp.width);
  const H = Math.round(vp.height);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  for (let y = 0; y < H; y += 2048)
    for (let x = 0; x < W; x += 2048) {
      const img = await renderTile(doc, page, W, H, rot, x, y, Math.min(2048, W - x), Math.min(2048, H - y));
      ctx.putImageData(img, x, y);
    }
  return ctx.getImageData(0, 0, W, H);
}

/** Der andere Stand: ein geöffnetes Register oder ein eigens geöffnetes PDF; zeichnet eine Seite auf die gewünschte Breite */
interface Other {
  name: string;
  pages: number;
  render(page: number, width: number): Promise<ImageData>;
  close(): void;
}

/** Ein geöffnetes Register als anderer Stand */
function tabOther(t: OpenTab): Other {
  const pages = t.session.state.pages;
  return {
    name: t.name,
    pages: pages.length,
    async render(i, width) {
      const ref = pages[i]!;
      const r = await t.session.renderPage(ref, width / t.session.viewport(ref, 1).width, { maxSide: MAX_SIDE });
      return r.canvas.getContext("2d")!.getImageData(0, 0, r.canvas.width, r.canvas.height);
    },
    close() {},
  };
}

async function pdfOther(bytes: Uint8Array, name: string): Promise<Other | null> {
  let password: string | undefined;
  for (;;) {
    try {
      const d = await openPdf(bytes, password);
      return {
        name,
        pages: d.pages.length,
        render(i, width) {
          const pb = d.pages[i]!;
          const vp1 = new PageViewport(pb.bbox, pb.rotate, 1);
          return renderFull(d.doc, i, new PageViewport(pb.bbox, pb.rotate, width / vp1.width), 0);
        },
        close: () => void closePdf(d.doc),
      };
    } catch (e) {
      if (!(e instanceof PasswordRequired)) throw e;
      const pw = await promptBox("Passwort", "Diese Datei ist geschützt. Passwort:", "", { type: "password" });
      if (pw === null) return null;
      password = pw;
    }
  }
}

/** Den anderen Stand wählen (gemeinsames Fenster: Register, Bauportal, Datei) und öffnen */
async function pickOther(current: string, tabs: OpenTab[]): Promise<Other | null> {
  const q = (await waehleQuellen({ titel: "Planvergleich – anderen Stand wählen", knopf: "Vergleichen", tabs, aktuell: current }))?.[0];
  if (!q) return null;
  if ("tab" in q) return tabOther(q.tab);
  if ("datei" in q) return pdfOther(await readFile(q.datei), baseName(q.datei));
  const prog = progress("Planvergleich", false);
  prog.set(0, 1, "Plan wird aus dem Bauportal geladen …");
  try {
    return await pdfOther(await planPdf(q.pfad), q.name);
  } finally {
    prog.close();
  }
}

export async function comparePlans(session: Session, currentIndex: number, tabs: OpenTab[], onInsert: (ref: PageRef, dataUrl: string) => void) {
  const refA = session.state.pages[currentIndex];
  if (!refA || refA.src === -1) {
    toast("Bitte eine Planseite anzeigen (alter Stand).", "info");
    return;
  }
  const other = await pickOther(session.name, tabs).catch((e) => {
    toast(String(e instanceof Error ? e.message : e), "error");
    return null;
  });
  if (!other) return;
  let pageB = 0;
  if (other.pages > 1) {
    const v = await promptBox("Planvergleich", `Welche Seite aus „${other.name}“ (1–${other.pages})?`, String(Math.min(currentIndex + 1, other.pages)));
    if (v === null) return other.close();
    pageB = Math.min(other.pages, Math.max(1, parseInt(v, 10) || 1)) - 1;
  }

  const prog = progress("Planvergleich", false);
  prog.set(0, 3, "Alter Stand wird gezeichnet …");
  try {
    const vpA1 = session.viewport(refA, 1);
    const scale = Math.min(300 / 72, MAX_SIDE / Math.max(vpA1.width, vpA1.height));
    const a = await session.renderPage(refA, scale, { maxSide: MAX_SIDE });
    const imgA = a.canvas.getContext("2d")!.getImageData(0, 0, a.canvas.width, a.canvas.height);
    prog.set(1, 3, "Neuer Stand wird gezeichnet …");
    // neuen Stand auf gleiche Breite bringen
    const imgB = await other.render(pageB, imgA.width);
    prog.set(2, 3, "Unterschiede werden berechnet …");
    prog.close();
    showCompare(imgA, imgB, `${session.name} S. ${currentIndex + 1}`, `${other.name} S. ${pageB + 1}`, (dataUrl) => onInsert(refA, dataUrl));
  } catch (e) {
    prog.close();
    toast("Planvergleich fehlgeschlagen: " + String(e), "error");
  } finally {
    other.close();
  }
}

function showCompare(imgA: ImageData, imgB: ImageData, nameA: string, nameB: string, insert: (dataUrl: string) => void) {
  const W = imgA.width;
  const H = imgA.height;
  const canvas = el("canvas", { class: "cmp-canvas" }) as HTMLCanvasElement;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const out = ctx.createImageData(W, H);
  let dx = 0;
  let dy = 0;
  const offsetLabel = el("span", { class: "muted" }, "");
  const draw = () => {
    composeDiff(imgA.data, imgB.data, out.data, imgB.width, W, Math.min(H, imgB.height), dx, dy);
    ctx.putImageData(out, 0, 0);
    offsetLabel.textContent = dx || dy ? `Versatz ${dx} / ${dy} px` : "";
  };
  draw();

  // Zoom und Verschieben
  let zoom = 0;
  const wrap = el("div", { class: "cmp-view" }, canvas);
  const applyZoom = () => {
    canvas.style.width = `${W * zoom}px`;
    canvas.style.height = `${H * zoom}px`;
  };
  wrap.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = wrap.getBoundingClientRect();
    const mx = e.clientX - r.left + wrap.scrollLeft;
    const my = e.clientY - r.top + wrap.scrollTop;
    const f = Math.exp(-e.deltaY * 0.002);
    const nz = Math.min(4, Math.max(0.02, zoom * f));
    wrap.scrollLeft = (mx * nz) / zoom - (e.clientX - r.left);
    wrap.scrollTop = (my * nz) / zoom - (e.clientY - r.top);
    zoom = nz;
    applyZoom();
  }, { passive: false });
  let pan: { x: number; y: number; l: number; t: number } | null = null;
  wrap.addEventListener("pointerdown", (e) => {
    pan = { x: e.clientX, y: e.clientY, l: wrap.scrollLeft, t: wrap.scrollTop };
    wrap.setPointerCapture(e.pointerId);
  });
  wrap.addEventListener("pointermove", (e) => {
    if (!pan) return;
    wrap.scrollLeft = pan.l - (e.clientX - pan.x);
    wrap.scrollTop = pan.t - (e.clientY - pan.y);
  });
  wrap.addEventListener("pointerup", () => (pan = null));

  const nudge = (x: number, y: number) => (e: MouseEvent) => {
    const k = e.shiftKey ? 10 : 1;
    dx += x * k;
    dy += y * k;
    draw();
  };
  const btn = (label: string, f: (e: MouseEvent) => void, title = "") => {
    const b = el("button", { class: "btn small", title }, label);
    b.addEventListener("click", f);
    return b;
  };
  const legend = el(
    "div",
    { class: "cmp-legend" },
    el("span", { class: "sw red" }), `nur alter Stand (${nameA})`,
    el("span", { class: "sw blue" }), `nur neuer Stand (${nameB})`,
    el("span", { class: "sw dark" }), "unverändert",
  );
  const tools = el(
    "div",
    { class: "row" },
    el("span", { class: "muted" }, "Ausrichten:"),
    btn("←", nudge(-1, 0), "neuen Stand nach links (Umschalt: 10 px)"),
    btn("→", nudge(1, 0), "nach rechts"),
    btn("↑", nudge(0, -1), "nach oben"),
    btn("↓", nudge(0, 1), "nach unten"),
    btn("0", () => { dx = 0; dy = 0; draw(); }, "Versatz zurücksetzen"),
    offsetLabel,
    el("span", { class: "spacer" }),
    btn("Als Bild speichern …", async () => {
      const path = await pickSavePath("Planvergleich.png", "png");
      if (!path) return;
      const blob: Blob = await new Promise((r) => canvas.toBlob((b) => r(b!), "image/png"));
      await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
      toast("Bild gespeichert");
    }),
    btn("Als Seite einfügen", () => {
      insert(canvas.toDataURL("image/png"));
      toast("Vergleich als neue Seite eingefügt");
    }),
  );
  const body = el("div", { class: "cmp" }, legend, wrap, tools);
  void modal({
    title: "Planvergleich",
    body,
    wide: true,
    buttons: [{ label: "Schließen", value: true, primary: true }],
    cancelValue: true,
    onOpen: (root) => {
      root.classList.add("fullscreen");
      requestAnimationFrame(() => {
        zoom = Math.min(wrap.clientWidth / W, wrap.clientHeight / H);
        applyZoom();
      });
    },
  });
}
