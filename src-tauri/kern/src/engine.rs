//! PDF-Engine auf Basis von PDFium (der PDF-Engine aus Google Chrome).
//!
//! PDFium ist nicht für gleichzeitige Zugriffe gebaut. Deshalb gehören alle
//! Dokumente einem einzigen Engine-Thread; Aufrufe kommen über einen Kanal
//! und bekommen ihre Antwort über einen eigenen Rückkanal.

use pdfium_render::prelude::*;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::path::Path;
use std::sync::mpsc;

/// Seiten bleiben eine Weile geladen, damit Kacheln derselben Seite
/// nicht jedes Mal den Seiteninhalt neu einlesen müssen.
const PAGE_CACHE: usize = 12;

/// Größte erlaubte Kachel in Pixel (Schutz vor Speicherüberlauf)
const MAX_TILE: i32 = 4096;

// Render-Flags von PDFium
const FPDF_ANNOT: i32 = 0x01;
const FPDF_REVERSE_BYTE_ORDER: i32 = 0x10;
const FPDF_PRINTING: i32 = 0x800;
const FPDF_BITMAP_BGRA: i32 = 4;

#[derive(Serialize, Clone)]
pub struct PageInfo {
    /// sichtbarer Seitenbereich (Crop-Box) im PDF-Benutzerraum: [x0, y0, x1, y1]
    pub bbox: [f32; 4],
    /// Drehung aus dem PDF selbst (0/90/180/270)
    pub rotate: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocInfo {
    pub doc: u32,
    pub pages: Vec<PageInfo>,
    /// Dokument ist verschlüsselt (Kennwort- oder Rechteschutz)
    pub encrypted: bool,
    /// Ändern laut Rechten erlaubt
    pub may_modify: bool,
    /// Drucken laut Rechten erlaubt
    pub may_print: bool,
}

/// Ein zusammenhängendes Textstück einer Zeile (für Suche, Auswahl, Text ändern)
#[derive(Serialize)]
pub struct TextRun {
    pub text: String,
    /// umgebendes Rechteck im PDF-Raum [x0, y0, x1, y1]
    pub bbox: [f32; 4],
    /// Grundlinien-Anfang des ersten Zeichens
    pub origin: [f32; 2],
    /// linke/rechte Kante jedes Zeichens entlang der Laufrichtung (für Teiltreffer)
    pub xs: Vec<[f32; 2]>,
    pub size: f32,
    pub font: String,
    pub bold: bool,
    pub serif: bool,
    pub mono: bool,
    /// Laufrichtung in Grad (gegen den Uhrzeigersinn, PDF-Raum)
    pub angle: f32,
    /// Zeichenindex des ersten Zeichens und Anzahl Zeichen (für Textänderungen)
    pub start: i32,
    pub count: i32,
}

struct Doc {
    handle: FPDF_DOCUMENT,
    // PDFium liest aus diesem Puffer, solange das Dokument offen ist
    _bytes: Vec<u8>,
}

pub struct Engine {
    pdfium: Pdfium,
    docs: HashMap<u32, Doc>,
    pub(crate) font_cache: HashMap<std::path::PathBuf, Vec<u8>>,
    passwords: HashMap<u32, String>,
    /// je Dokument schon eingebettete Ersatzschriften (Schlüssel: Dokument, Schriftwahl)
    pub(crate) loaded_fonts: HashMap<(u32, String), (FPDF_FONT, String, String)>,
    next_id: u32,
    pages: VecDeque<((u32, i32), FPDF_PAGE)>,
}

type Job = Box<dyn FnOnce(&mut Engine) + Send>;

/// Griff auf den Engine-Thread
#[derive(Clone)]
pub struct EngineHandle {
    tx: mpsc::Sender<Job>,
}

impl EngineHandle {
    /// Startet den Engine-Thread. `lib_dirs` sind die Ordner, in denen pdfium.dll gesucht wird.
    pub fn start(lib_dirs: Vec<std::path::PathBuf>) -> Result<Self, String> {
        let (tx, rx) = mpsc::channel::<Job>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        std::thread::Builder::new()
            .name("pdfium".into())
            .spawn(move || {
                let pdfium = match bind(&lib_dirs) {
                    Ok(p) => p,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                let _ = ready_tx.send(Ok(()));
                let mut engine = Engine { pdfium, docs: HashMap::new(), font_cache: HashMap::new(), passwords: HashMap::new(), loaded_fonts: HashMap::new(), next_id: 1, pages: VecDeque::new() };
                while let Ok(job) = rx.recv() {
                    job(&mut engine);
                }
                engine.close_all();
            })
            .map_err(|e| e.to_string())?;
        ready_rx.recv().map_err(|e| e.to_string())??;
        Ok(Self { tx })
    }

    /// Führt eine Aufgabe im Engine-Thread aus und wartet asynchron auf das Ergebnis
    pub async fn run<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&mut Engine) -> Result<T, String> + Send + 'static,
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.tx
            .send(Box::new(move |e: &mut Engine| {
                let _ = tx.send(f(e));
            }))
            .map_err(|_| "PDF-Engine ist beendet".to_string())?;
        rx.await.map_err(|_| "PDF-Engine hat nicht geantwortet".to_string())?
    }

    /// Blockierende Variante (für Tests)
    #[cfg(test)]
    pub fn run_blocking<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&mut Engine) -> Result<T, String> + Send + 'static,
    {
        let (tx, rx) = mpsc::channel();
        self.tx
            .send(Box::new(move |e: &mut Engine| {
                let _ = tx.send(f(e));
            }))
            .map_err(|_| "PDF-Engine ist beendet".to_string())?;
        rx.recv().map_err(|_| "PDF-Engine hat nicht geantwortet".to_string())?
    }
}

fn bind(dirs: &[std::path::PathBuf]) -> Result<Pdfium, String> {
    let mut last = String::from("pdfium-Bibliothek nicht gefunden");
    for d in dirs {
        let p = Pdfium::pdfium_platform_library_name_at_path(d);
        if !Path::new(&p).exists() {
            continue;
        }
        match Pdfium::bind_to_library(&p) {
            Ok(b) => return Ok(Pdfium::new(b)),
            Err(e) => last = format!("{}: {e:?}", p.display()),
        }
    }
    // zuletzt: Systempfad
    Pdfium::bind_to_system_library()
        .map(Pdfium::new)
        .map_err(|_| last)
}

impl Engine {
    pub(crate) fn bindings(&self) -> &dyn PdfiumLibraryBindings {
        self.pdfium.bindings()
    }

    fn b(&self) -> &dyn PdfiumLibraryBindings {
        self.pdfium.bindings()
    }

    pub(crate) fn doc_handle(&self, id: u32) -> Result<FPDF_DOCUMENT, String> {
        self.docs.get(&id).map(|d| d.handle).ok_or_else(|| "Dokument ist nicht geöffnet".to_string())
    }

    /// Zweites, unabhängiges Exemplar eines Dokuments (für Textänderungen)
    pub fn clone_doc(&mut self, id: u32) -> Result<DocInfo, String> {
        let bytes = self.docs.get(&id).ok_or("Dokument ist nicht geöffnet")?._bytes.clone();
        self.open(bytes, self.passwords.get(&id).cloned())
    }

    fn close_all(&mut self) {
        let ids: Vec<u32> = self.docs.keys().copied().collect();
        for id in ids {
            self.close(id);
        }
    }

    pub fn open(&mut self, bytes: Vec<u8>, password: Option<String>) -> Result<DocInfo, String> {
        let handle = unsafe { self.b().FPDF_LoadMemDocument64(&bytes, password.as_deref()) };
        if handle.is_null() {
            let code = unsafe { self.b().FPDF_GetLastError() };
            return Err(match code {
                4 => "PASSWORD".to_string(), // Passwort nötig oder falsch
                2 => "Datei nicht gefunden".into(),
                3 => "Die Datei ist kein gültiges PDF oder beschädigt".into(),
                5 => "Nicht unterstütztes Sicherheitsverfahren".into(),
                _ => format!("PDF konnte nicht geöffnet werden (Fehler {code})"),
            });
        }
        let id = self.next_id;
        self.next_id += 1;
        self.docs.insert(id, Doc { handle, _bytes: bytes });
        if let Some(pw) = password {
            self.passwords.insert(id, pw);
        }
        let count = unsafe { self.b().FPDF_GetPageCount(handle) };
        let mut pages = Vec::with_capacity(count.max(0) as usize);
        for i in 0..count {
            let page = self.page(id, i)?;
            let mut r = FS_RECTF { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 };
            unsafe { self.b().FPDF_GetPageBoundingBox(page, &mut r) };
            let rot = unsafe { self.b().FPDFPage_GetRotation(page) };
            pages.push(PageInfo { bbox: [r.left, r.bottom, r.right, r.top], rotate: (rot.rem_euclid(4)) * 90 });
        }
        let encrypted = unsafe { self.b().FPDF_GetSecurityHandlerRevision(handle) } != -1;
        let perms = unsafe { self.b().FPDF_GetDocPermissions(handle) } as u32;
        // Bit 3 (Wert 4): Drucken, Bit 4 (Wert 8): Ändern; unverschlüsselt ist alles erlaubt
        Ok(DocInfo { doc: id, pages, encrypted, may_modify: !encrypted || perms & 8 != 0, may_print: !encrypted || perms & 4 != 0 })
    }

    pub fn close(&mut self, id: u32) {
        let keep: VecDeque<_> = self.pages.drain(..).collect();
        for ((d, i), p) in keep {
            if d == id {
                unsafe { self.b().FPDF_ClosePage(p) };
            } else {
                self.pages.push_back(((d, i), p));
            }
        }
        self.passwords.remove(&id);
        self.loaded_fonts.retain(|(d, _), _| *d != id);
        if let Some(doc) = self.docs.remove(&id) {
            unsafe { self.b().FPDF_CloseDocument(doc.handle) };
        }
    }

    /// Seite aus dem Zwischenspeicher holen oder laden
    pub(crate) fn page(&mut self, doc: u32, index: i32) -> Result<FPDF_PAGE, String> {
        if let Some(pos) = self.pages.iter().position(|(k, _)| *k == (doc, index)) {
            let entry = self.pages.remove(pos).unwrap();
            let p = entry.1;
            self.pages.push_back(entry);
            return Ok(p);
        }
        let handle = self.docs.get(&doc).ok_or("Dokument ist nicht geöffnet")?.handle;
        let p = unsafe { self.b().FPDF_LoadPage(handle, index) };
        if p.is_null() {
            return Err(format!("Seite {} konnte nicht geladen werden", index + 1));
        }
        self.pages.push_back(((doc, index), p));
        while self.pages.len() > PAGE_CACHE {
            if let Some((_, old)) = self.pages.pop_front() {
                unsafe { self.b().FPDF_ClosePage(old) };
            }
        }
        Ok(p)
    }

    /// Kachel einer Seite als RGBA zeichnen.
    /// `full_w/full_h`: Größe der ganzen (gedrehten) Seite in Pixel,
    /// `x/y/w/h`: Ausschnitt daraus, `rot`: zusätzliche Drehung (0..3 × 90° im Uhrzeigersinn).
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &mut self,
        doc: u32,
        index: i32,
        full_w: i32,
        full_h: i32,
        rot: i32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        print: bool,
    ) -> Result<Vec<u8>, String> {
        if w <= 0 || h <= 0 || w > MAX_TILE || h > MAX_TILE {
            return Err("Ungültige Kachelgröße".into());
        }
        let page = self.page(doc, index)?;
        let b = self.b();
        unsafe {
            let bmp = b.FPDFBitmap_CreateEx(w, h, FPDF_BITMAP_BGRA, std::ptr::null_mut(), 0);
            if bmp.is_null() {
                return Err("Zu wenig Speicher für die Darstellung".into());
            }
            b.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xFFFFFFFF);
            let mut flags = FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER;
            if print {
                flags |= FPDF_PRINTING;
            }
            b.FPDF_RenderPageBitmap(bmp, page, -x, -y, full_w, full_h, rot.rem_euclid(4), flags);
            let stride = b.FPDFBitmap_GetStride(bmp) as usize;
            let buf = b.FPDFBitmap_GetBuffer(bmp) as *const u8;
            let row = (w as usize) * 4;
            let mut out = vec![0u8; row * h as usize];
            for r in 0..h as usize {
                std::ptr::copy_nonoverlapping(buf.add(r * stride), out.as_mut_ptr().add(r * row), row);
            }
            b.FPDFBitmap_Destroy(bmp);
            Ok(out)
        }
    }

    /// Text einer Seite als Zeilenstücke
    pub fn text(&mut self, doc: u32, index: i32) -> Result<Vec<TextRun>, String> {
        let page = self.page(doc, index)?;
        let b = self.b();
        let tp = unsafe { b.FPDFText_LoadPage(page) };
        if tp.is_null() {
            return Ok(vec![]);
        }
        let n = unsafe { b.FPDFText_CountChars(tp) };
        let mut runs: Vec<TextRun> = Vec::new();
        let mut cur: Option<TextRun> = None;
        let mut last_font_key = String::new();

        for i in 0..n {
            let code = unsafe { b.FPDFText_GetUnicode(tp, i) };
            let ch = char::from_u32(code).unwrap_or('\u{FFFD}');
            if ch == '\r' || ch == '\n' || ch == '\u{2}' {
                if let Some(r) = cur.take() {
                    runs.push(r);
                }
                continue;
            }
            let (mut l, mut r, mut bt, mut t) = (0f64, 0f64, 0f64, 0f64);
            unsafe { b.FPDFText_GetCharBox(tp, i, &mut l, &mut r, &mut bt, &mut t) };
            let (mut ox, mut oy) = (0f64, 0f64);
            unsafe { b.FPDFText_GetCharOrigin(tp, i, &mut ox, &mut oy) };
            // Schriftgröße wie gezeichnet: Tf-Größe mal Skalierung der Textmatrix (CAD-Pläne schreiben oft „1 Tf“
            // und skalieren über die Matrix – nur Tf ergab ein winziges Eingabefeld beim Ändern, 04.12.2026)
            let tf = unsafe { b.FPDFText_GetFontSize(tp, i) } as f32;
            let mut m = FS_MATRIX { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: 0.0, f: 0.0 };
            let skala = if unsafe { b.FPDFText_GetMatrix(tp, i, &mut m) } != 0 { (m.c * m.c + m.d * m.d).sqrt() } else { 1.0 };
            let size = if skala > 0.0 { tf * skala } else { tf };
            let angle_rad = unsafe { b.FPDFText_GetCharAngle(tp, i) };
            let angle = if angle_rad < 0.0 { 0.0 } else { angle_rad.to_degrees() };
            let is_space = ch.is_whitespace();

            // Schriftname und -eigenschaften
            let mut flags: i32 = 0;
            let mut name_buf = [0u8; 128];
            let len = unsafe {
                b.FPDFText_GetFontInfo(tp, i, name_buf.as_mut_ptr() as *mut c_void, name_buf.len() as _, &mut flags)
            } as usize;
            let font = String::from_utf8_lossy(&name_buf[..len.saturating_sub(1).min(name_buf.len())]).to_string();
            let weight = unsafe { b.FPDFText_GetFontWeight(tp, i) };
            let lower = font.to_lowercase();
            let bold = weight >= 600 || lower.contains("bold") || lower.contains("black") || lower.contains("heavy");
            let serif = (flags & 0x2) != 0 || lower.contains("times") || (lower.contains("serif") && !lower.contains("sans"));
            let mono = (flags & 0x1) != 0 || lower.contains("courier") || lower.contains("mono");
            let font_key = format!("{font}|{size:.1}|{angle:.0}");

            // gehört das Zeichen noch zum aktuellen Stück?
            let along = |a: f32, px: f64, py: f64| -> f32 {
                let rad = a.to_radians();
                (px as f32) * rad.cos() + (py as f32) * rad.sin()
            };
            let across = |a: f32, px: f64, py: f64| -> f32 {
                let rad = a.to_radians();
                -(px as f32) * rad.sin() + (py as f32) * rad.cos()
            };
            let breaks = match &cur {
                None => false,
                Some(run) => {
                    let s = run.size.max(1.0);
                    let same_line = (across(run.angle, ox, oy) - across(run.angle, run.origin[0] as f64, run.origin[1] as f64)).abs() < s * 0.35;
                    let last_right = run.xs.last().map(|v| v[1]).unwrap_or(0.0);
                    let gap = along(run.angle, ox, oy) - last_right;
                    !same_line || gap > s * 1.6 || gap < -s * 0.6 || (font_key != last_font_key && !is_space)
                }
            };
            if breaks {
                if let Some(r) = cur.take() {
                    runs.push(r);
                }
            }
            if cur.is_none() && is_space {
                continue; // Stücke nicht mit Leerzeichen beginnen
            }
            let has_box = r > l || t > bt;
            let run = cur.get_or_insert_with(|| TextRun {
                text: String::new(),
                bbox: [l as f32, bt as f32, r as f32, t as f32],
                origin: [ox as f32, oy as f32],
                xs: Vec::new(),
                size,
                font: font.clone(),
                bold,
                serif,
                mono,
                angle,
                start: i,
                count: 0,
            });
            run.text.push(ch);
            run.count = i - run.start + 1;
            // Position entlang der Laufrichtung
            let (a0, a1) = if has_box {
                let corners = [(l, bt), (r, bt), (l, t), (r, t)];
                let vals: Vec<f32> = corners.iter().map(|(px, py)| along(run.angle, *px, *py)).collect();
                (vals.iter().cloned().fold(f32::MAX, f32::min), vals.iter().cloned().fold(f32::MIN, f32::max))
            } else {
                let p = along(run.angle, ox, oy);
                (p, p + size * 0.3)
            };
            run.xs.push([a0, a1]);
            if has_box {
                run.bbox[0] = run.bbox[0].min(l as f32);
                run.bbox[1] = run.bbox[1].min(bt as f32);
                run.bbox[2] = run.bbox[2].max(r as f32);
                run.bbox[3] = run.bbox[3].max(t as f32);
            }
            last_font_key = font_key;
        }
        if let Some(r) = cur.take() {
            runs.push(r);
        }
        unsafe { b.FPDFText_ClosePage(tp) };
        // abschließende Leerzeichen entfernen
        for r in runs.iter_mut() {
            while r.text.ends_with(char::is_whitespace) {
                r.text.pop();
                r.xs.pop();
            }
        }
        runs.retain(|r| !r.text.is_empty());
        Ok(runs)
    }
}
