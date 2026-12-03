// Drucken: fertiges PDF (mit Anmerkungen) über PDFium in Druckqualität zeichnen

import type { Session } from "../core/session";
import { exportPdf } from "../core/exporter";
import { closePdf, openPdf, renderTile } from "../core/engine";
import { PageViewport } from "../core/viewport";
import { progress, toast } from "../ui/dialog";

const DPI = 200;

export async function printDocument(session: Session) {
  const prog = progress("Drucken wird vorbereitet");
  let doc = -1;
  const root = document.createElement("div");
  root.id = "print-root";
  try {
    const bytes = await exportPdf(await session.exportSources(), session.state);
    const eng = await openPdf(bytes);
    doc = eng.doc;
    for (let i = 0; i < eng.pages.length; i++) {
      if (prog.cancelled) return;
      prog.set(i, eng.pages.length, `Seite ${i + 1} von ${eng.pages.length} …`);
      const p = eng.pages[i];
      let vp = new PageViewport(p.bbox, p.rotate, DPI / 72);
      const longest = Math.max(vp.width, vp.height);
      if (longest > 7000) vp = new PageViewport(p.bbox, p.rotate, (DPI / 72) * (7000 / longest));
      const W = Math.round(vp.width);
      const H = Math.round(vp.height);
      const c = document.createElement("canvas");
      c.width = W;
      c.height = H;
      const ctx = c.getContext("2d")!;
      for (let y = 0; y < H; y += 2048)
        for (let x = 0; x < W; x += 2048)
          ctx.putImageData(await renderTile(doc, i, W, H, 0, x, y, Math.min(2048, W - x), Math.min(2048, H - y), true), x, y);
      const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), "image/png"));
      const img = document.createElement("img");
      img.src = URL.createObjectURL(blob);
      // Seitengröße in mm für die Druckausgabe
      const wmm = ((vp.width / vp.scale) * 25.4) / 72;
      const hmm = ((vp.height / vp.scale) * 25.4) / 72;
      img.className = wmm > hmm ? "landscape" : "portrait";
      img.style.aspectRatio = `${W} / ${H}`;
      root.append(img);
    }
    prog.close();
    document.body.append(root);
    await Promise.all([...root.querySelectorAll("img")].map((im) => (im as HTMLImageElement).decode().catch(() => undefined)));
    window.print();
  } catch (e) {
    prog.close();
    toast("Drucken fehlgeschlagen: " + String(e), "error");
  } finally {
    prog.close();
    if (doc >= 0) void closePdf(doc);
    // nach dem Druckdialog aufräumen
    setTimeout(() => {
      root.querySelectorAll("img").forEach((im) => URL.revokeObjectURL((im as HTMLImageElement).src));
      root.remove();
    }, 1000);
  }
}
