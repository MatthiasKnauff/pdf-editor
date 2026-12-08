//! Text im PDF wirklich ändern (nicht abdecken): Textobjekte im Seiteninhalt
//! werden umgeschrieben – möglichst in der Originalschrift.

use crate::engine::Engine;
use crate::fonts::{self, Kind};
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const FPDF_FONT_TRUETYPE: i32 = 2;
const FPDF_PAGEOBJ_TEXT: i32 = 1;

#[derive(Deserialize, Clone)]
pub struct TextEdit {
    pub id: String,
    pub page: i32,
    /// erstes Zeichen des Textstücks (Zeichenindex der Originalseite)
    pub start: i32,
    pub count: i32,
    pub original: String,
    /// neuer Text; Zeilenumbrüche ergeben weitere Zeilen darunter
    pub text: String,
    /// gewählte Farbe (#rrggbb) – ohne: Farbe des Originals
    #[serde(default)]
    pub color: Option<String>,
}

fn hex_color(s: &str) -> Option<(u32, u32, u32)> {
    let h = s.strip_prefix('#')?;
    if h.len() != 6 {
        return None;
    }
    let v = u32::from_str_radix(h, 16).ok()?;
    Some((v >> 16, (v >> 8) & 0xff, v & 0xff))
}

#[derive(Serialize)]
pub struct EditResult {
    pub id: String,
    /// "original" | "system" | "similar" | "standard" | "failed"
    pub how: String,
    /// verwendete Schrift (für die Anzeige)
    pub font: String,
}

struct Plan {
    edit: TextEdit,
    objects: Vec<FPDF_PAGEOBJECT>,
    obj_text: String,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

impl Engine {
    fn obj_text(&self, obj: FPDF_PAGEOBJECT, tp: FPDF_TEXTPAGE) -> String {
        let b = self.bindings();
        let len = unsafe { b.FPDFTextObj_GetText(obj, tp, std::ptr::null_mut(), 0) } as usize;
        if len <= 1 {
            return String::new();
        }
        let mut buf = vec![0u16; len];
        unsafe { b.FPDFTextObj_GetText(obj, tp, buf.as_mut_ptr(), len as _) };
        while buf.last() == Some(&0) {
            buf.pop();
        }
        String::from_utf16_lossy(&buf)
    }

    fn font_name(&self, font: FPDF_FONT) -> String {
        let b = self.bindings();
        let mut buf = vec![0u8; 256];
        let n = unsafe { b.FPDFFont_GetBaseFontName(font, buf.as_mut_ptr() as *mut _, buf.len() as _) } as usize;
        String::from_utf8_lossy(&buf[..n.saturating_sub(1).min(buf.len())]).to_string()
    }

    /// Text eines Objekts setzen und prüfen, ob er unverändert zurückgelesen wird
    /// (nur dann enthält die Schrift alle Zeichen)
    fn set_text_checked(&mut self, page: FPDF_PAGE, obj: FPDF_PAGEOBJECT, text: &str) -> bool {
        let b = self.bindings();
        let w = wide(text);
        if unsafe { b.FPDFText_SetText(obj, w.as_ptr()) } == 0 {
            return false;
        }
        let tp = unsafe { b.FPDFText_LoadPage(page) };
        if tp.is_null() {
            return false;
        }
        let back = self.obj_text(obj, tp);
        unsafe { b.FPDFText_ClosePage(tp) };
        let norm = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
        norm(&back) == norm(text)
    }

    /// Ersatzschrift einmal je Dokument einbetten, danach wiederverwenden
    fn load_font(&mut self, doc_id: u32, doc: FPDF_DOCUMENT, name: &str, kind: Kind, bold: bool, italic: bool) -> (FPDF_FONT, String, String) {
        let key = (doc_id, format!("{}|{:?}|{bold}|{italic}", fonts::family_key(name), kind));
        if let Some(f) = self.loaded_fonts.get(&key) {
            return f.clone();
        }
        let f = self.load_font_new(doc, name, kind, bold, italic);
        if !f.0.is_null() {
            self.loaded_fonts.insert(key, f.clone());
        }
        f
    }

    fn load_font_new(&mut self, doc: FPDF_DOCUMENT, name: &str, kind: Kind, bold: bool, italic: bool) -> (FPDF_FONT, String, String) {
        if let Some((path, same)) = fonts::system_font(name, kind, bold, italic) {
            let data = self
                .font_cache
                .entry(path.clone())
                .or_insert_with(|| std::fs::read(&path).unwrap_or_default())
                .clone();
            if !data.is_empty() {
                let f = unsafe { self.bindings().FPDFText_LoadFont(doc, data.as_ptr(), data.len() as _, FPDF_FONT_TRUETYPE, 1) };
                if !f.is_null() {
                    let label = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
                    return (f, if same { "system".into() } else { "similar".into() }, label);
                }
            }
        }
        let std = fonts::standard_font(kind, bold, italic);
        (unsafe { self.bindings().FPDFText_LoadStandardFont(doc, std) }, "standard".into(), std.to_string())
    }

    /// Änderungen auf ein (frisch geladenes) Dokument anwenden
    pub fn apply_edits(&mut self, doc: u32, edits: Vec<TextEdit>) -> Result<Vec<EditResult>, String> {
        let handle = self.doc_handle(doc)?;
        let mut by_page: HashMap<i32, Vec<TextEdit>> = HashMap::new();
        for e in edits {
            by_page.entry(e.page).or_default().push(e);
        }
        let mut results = Vec::new();
        for (index, list) in by_page {
            let page = self.page(doc, index)?;
            // 1. Pläne erstellen, solange der Seitentext noch dem Original entspricht
            let tp = unsafe { self.bindings().FPDFText_LoadPage(page) };
            if tp.is_null() {
                continue;
            }
            let mut plans = Vec::new();
            for e in list {
                let mut objects: Vec<FPDF_PAGEOBJECT> = Vec::new();
                for i in e.start..e.start + e.count {
                    let o = unsafe { self.bindings().FPDFText_GetTextObject(tp, i) };
                    if !o.is_null() && !objects.contains(&o) {
                        objects.push(o);
                    }
                }
                let obj_text = objects.first().map(|o| self.obj_text(*o, tp)).unwrap_or_default();
                plans.push(Plan { edit: e, objects, obj_text });
            }
            unsafe { self.bindings().FPDFText_ClosePage(tp) };

            // 2. ändern
            for plan in plans {
                let r = self.apply_one(doc, handle, page, &plan);
                results.push(r);
            }
            unsafe { self.bindings().FPDFPage_GenerateContent(page) };
        }
        Ok(results)
    }

    fn apply_one(&mut self, doc_id: u32, doc: FPDF_DOCUMENT, page: FPDF_PAGE, plan: &Plan) -> EditResult {
        let e = &plan.edit;
        let fail = |id: &str| EditResult { id: id.to_string(), how: "failed".into(), font: String::new() };
        let Some(&first) = plan.objects.first() else { return fail(&e.id) };
        let b = self.bindings();
        if unsafe { b.FPDFPageObj_GetType(first) } != FPDF_PAGEOBJ_TEXT {
            return fail(&e.id);
        }

        // erste Zeile ersetzt das Stück, weitere Zeilen kommen darunter
        let mut lines = e.text.split('\n').map(|l| l.trim_end_matches('\r'));
        let first_line = lines.next().unwrap_or_default().to_string();
        let more: Vec<String> = lines.map(str::to_string).collect();

        // Text des ersten Objekts: ganzes Stück ersetzen oder nur den Teil der Zeile
        let single = plan.objects.len() == 1;
        let new_obj_text = if single && plan.obj_text.trim() != e.original.trim() && plan.obj_text.contains(e.original.trim()) {
            plan.obj_text.replacen(e.original.trim(), &first_line, 1)
        } else {
            first_line
        };

        let font = unsafe { b.FPDFTextObj_GetFont(first) };
        let font_name = if font.is_null() { String::new() } else { self.font_name(font) };
        let display_name = font_name.split('+').next_back().unwrap_or(&font_name).to_string();

        // übrige Objekte des Stücks entfernen (Wörter als Einzelobjekte)
        let remove_rest = |eng: &mut Engine| {
            for o in plan.objects.iter().skip(1) {
                unsafe {
                    if eng.bindings().FPDFPage_RemoveObject(page, *o) != 0 {
                        eng.bindings().FPDFPageObj_Destroy(*o);
                    }
                }
            }
        };

        // a) Originalschrift
        if self.set_text_checked(page, first, &new_obj_text) {
            remove_rest(self);
            self.finish_edit(doc_id, doc, page, first, &more, e.color.as_deref(), &font_name);
            return EditResult { id: e.id.clone(), how: "original".into(), font: display_name };
        }

        // b) gleiche Schrift aus dem System bzw. ähnliche: neues Textobjekt an gleicher Stelle
        let b = self.bindings();
        let mut size: f32 = 12.0;
        unsafe { b.FPDFTextObj_GetFontSize(first, &mut size) };
        let mut m = FS_MATRIX { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: 0.0, f: 0.0 };
        unsafe { b.FPDFPageObj_GetMatrix(first, &mut m) };
        let (mut cr, mut cg, mut cb, mut ca) = (0u32, 0u32, 0u32, 255u32);
        unsafe { b.FPDFPageObj_GetFillColor(first, &mut cr, &mut cg, &mut cb, &mut ca) };
        let mode = unsafe { b.FPDFTextObj_GetTextRenderMode(first) };
        let (mut bold, italic) = fonts::style_from_name(&font_name);
        let mut kind = Kind::Sans;
        if !font.is_null() {
            let flags = unsafe { b.FPDFFont_GetFlags(font) };
            let weight = unsafe { b.FPDFFont_GetWeight(font) };
            if flags & 0x1 != 0 {
                kind = Kind::Mono;
            } else if flags & 0x2 != 0 {
                kind = Kind::Serif;
            }
            bold |= weight >= 600;
        }
        let lower = font_name.to_lowercase();
        if lower.contains("times") || lower.contains("georgia") || lower.contains("garamond") || lower.contains("cambria") || lower.contains("antiqua") {
            kind = Kind::Serif;
        }
        if lower.contains("courier") || lower.contains("consol") || lower.contains("mono") {
            kind = Kind::Mono;
        }

        // Original wiederherstellen, falls SetText es verändert hat
        let w = wide(&plan.obj_text);
        unsafe { self.bindings().FPDFText_SetText(first, w.as_ptr()) };

        let (new_font, how, label) = self.load_font(doc_id, doc, &font_name, kind, bold, italic);
        if new_font.is_null() {
            return fail(&e.id);
        }
        let b = self.bindings();
        let obj = unsafe { b.FPDFPageObj_CreateTextObj(doc, new_font, size) };
        if obj.is_null() {
            return fail(&e.id);
        }
        let w = wide(&new_obj_text);
        unsafe {
            b.FPDFText_SetText(obj, w.as_ptr());
            b.FPDFPageObj_SetMatrix(obj, &m);
            b.FPDFPageObj_SetFillColor(obj, cr, cg, cb, ca);
            if mode >= 0 {
                b.FPDFTextObj_SetTextRenderMode(obj, mode);
            }
            b.FPDFPage_InsertObject(page, obj);
            for o in plan.objects.iter() {
                if b.FPDFPage_RemoveObject(page, *o) != 0 {
                    b.FPDFPageObj_Destroy(*o);
                }
            }
        }
        self.finish_edit(doc_id, doc, page, obj, &more, e.color.as_deref(), &font_name);
        let font = if how == "standard" { label } else { label_from_file(&label) };
        EditResult { id: e.id.clone(), how, font }
    }

    /// Farbe setzen und weitere Zeilen unter das geänderte Textobjekt stellen (gleiche Schrift, Größe, Richtung;
    /// fehlt der Originalschrift ein Zeichen, die Ersatzschrift wie bei der ersten Zeile)
    fn finish_edit(&mut self, doc_id: u32, doc: FPDF_DOCUMENT, page: FPDF_PAGE, target: FPDF_PAGEOBJECT, more: &[String], color: Option<&str>, font_name: &str) {
        let b = self.bindings();
        let (mut cr, mut cg, mut cb, mut ca) = (0u32, 0u32, 0u32, 255u32);
        unsafe { b.FPDFPageObj_GetFillColor(target, &mut cr, &mut cg, &mut cb, &mut ca) };
        if let Some((r, g, bl)) = color.and_then(hex_color) {
            (cr, cg, cb) = (r, g, bl);
            unsafe { b.FPDFPageObj_SetFillColor(target, cr, cg, cb, ca) };
        }
        if more.is_empty() {
            return;
        }
        let font = unsafe { b.FPDFTextObj_GetFont(target) };
        let mut size: f32 = 12.0;
        unsafe { b.FPDFTextObj_GetFontSize(target, &mut size) };
        let mut m = FS_MATRIX { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: 0.0, f: 0.0 };
        unsafe { b.FPDFPageObj_GetMatrix(target, &mut m) };
        let mode = unsafe { b.FPDFTextObj_GetTextRenderMode(target) };
        let (bold, italic) = fonts::style_from_name(font_name);
        for (i, line) in more.iter().enumerate() {
            if line.trim().is_empty() {
                continue; // Leerzeile: nur Abstand
            }
            // Zeilenabstand 1,2 × Schriftgröße entlang der Textrichtung nach unten
            let dy = 1.2 * size * (i as f32 + 1.0);
            let lm = FS_MATRIX { e: m.e - m.c * dy, f: m.f - m.d * dy, ..m };
            let place = |eng: &mut Engine, f: FPDF_FONT| -> Option<FPDF_PAGEOBJECT> {
                let b = eng.bindings();
                let o = unsafe { b.FPDFPageObj_CreateTextObj(doc, f, size) };
                if o.is_null() {
                    return None;
                }
                unsafe {
                    b.FPDFPageObj_SetMatrix(o, &lm);
                    b.FPDFPageObj_SetFillColor(o, cr, cg, cb, ca);
                    if mode >= 0 {
                        b.FPDFTextObj_SetTextRenderMode(o, mode);
                    }
                    b.FPDFPage_InsertObject(page, o);
                }
                Some(o)
            };
            if !font.is_null() {
                if let Some(o) = place(self, font) {
                    if self.set_text_checked(page, o, line) {
                        continue;
                    }
                    unsafe {
                        if self.bindings().FPDFPage_RemoveObject(page, o) != 0 {
                            self.bindings().FPDFPageObj_Destroy(o);
                        }
                    }
                }
            }
            let (f, _, _) = self.load_font(doc_id, doc, font_name, Kind::Sans, bold, italic);
            if let Some(o) = (!f.is_null()).then(|| place(self, f)).flatten() {
                let w = wide(line);
                unsafe { self.bindings().FPDFText_SetText(o, w.as_ptr()) };
            }
        }
    }
}

/// „arialbd“ -> „Arial“ für die Anzeige
fn label_from_file(stem: &str) -> String {
    let s = stem.to_lowercase();
    let name = if s.starts_with("arial") || s.starts_with("liberationsans") {
        "Arial"
    } else if s.starts_with("calibri") {
        "Calibri"
    } else if s.starts_with("times") || s.starts_with("liberationserif") {
        "Times New Roman"
    } else if s.starts_with("cour") || s.starts_with("liberationmono") {
        "Courier New"
    } else if s.starts_with("verdana") {
        "Verdana"
    } else if s.starts_with("tahoma") {
        "Tahoma"
    } else if s.starts_with("segoeui") {
        "Segoe UI"
    } else if s.starts_with("georgia") {
        "Georgia"
    } else if s.starts_with("trebuc") {
        "Trebuchet MS"
    } else if s.starts_with("consola") {
        "Consolas"
    } else {
        return stem.to_string();
    };
    name.to_string()
}

// ---- Speichern über PDFium ----

#[repr(C)]
struct Writer {
    base: FPDF_FILEWRITE,
    out: Vec<u8>,
}

unsafe extern "C" fn write_block(this: *mut FPDF_FILEWRITE, data: *const std::ffi::c_void, size: std::os::raw::c_ulong) -> std::os::raw::c_int {
    let w = this as *mut Writer;
    let slice = std::slice::from_raw_parts(data as *const u8, size as usize);
    (*w).out.extend_from_slice(slice);
    1
}

impl Engine {
    /// Dokument (mit Änderungen) als PDF-Bytes
    pub fn save(&mut self, doc: u32) -> Result<Vec<u8>, String> {
        let handle = self.doc_handle(doc)?;
        let mut w = Box::new(Writer { base: FPDF_FILEWRITE { version: 1, WriteBlock: Some(write_block) }, out: Vec::new() });
        let ok = unsafe { self.bindings().FPDF_SaveAsCopy(handle, &mut w.base as *mut FPDF_FILEWRITE, 2) };
        if ok == 0 {
            return Err("PDF konnte nicht erzeugt werden".into());
        }
        Ok(std::mem::take(&mut w.out))
    }
}
