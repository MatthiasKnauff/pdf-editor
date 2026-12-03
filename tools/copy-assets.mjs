// Kopiert Texterkennung (Tesseract) inkl. Sprachdaten nach public/,
// damit die OCR offline ohne Internet funktioniert.
import { cpSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nm = join(root, "node_modules");
const out = join(root, "public", "tesseract");
mkdirSync(join(out, "lang"), { recursive: true });

cpSync(join(nm, "tesseract.js/dist/worker.min.js"), join(out, "worker.min.js"));
for (const f of [
  "tesseract-core-lstm.wasm.js",
  "tesseract-core-simd-lstm.wasm.js",
  "tesseract-core-relaxedsimd-lstm.wasm.js",
]) {
  cpSync(join(nm, "tesseract.js-core", f), join(out, f));
}
for (const lang of ["deu", "eng"]) {
  const src = join(nm, `@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`);
  if (!existsSync(src)) throw new Error("Sprachdaten fehlen: " + src);
  cpSync(src, join(out, "lang", `${lang}.traineddata.gz`));
}
console.log("Texterkennung nach public/tesseract kopiert");
