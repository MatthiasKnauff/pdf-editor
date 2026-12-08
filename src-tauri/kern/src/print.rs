//! Drucken unter Windows: PDFium zeichnet die Seiten als Vektorgrafik direkt
//! auf den Drucker (wie Chrome/Edge). Unter anderen Systemen nicht verfügbar.

use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct Printer {
    pub name: String,
    pub default: bool,
}

#[derive(Serialize)]
pub struct Paper {
    pub id: i16,
    pub name: String,
    /// Größe in mm (Hochformat)
    pub w: f32,
    pub h: f32,
}

#[derive(Serialize)]
pub struct PrinterInfo {
    pub papers: Vec<Paper>,
    /// aktuell eingestelltes Papier des Druckers
    pub paper: i16,
}

#[derive(Deserialize, Clone)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct PrintJob {
    pub printer: String,
    pub title: String,
    /// Seitenindizes im (exportierten) Dokument
    pub pages: Vec<i32>,
    pub copies: i16,
    pub collate: bool,
    /// "fit" | "actual" | "shrink"
    pub scale: String,
    /// Papier-ID oder 0 = Einstellung des Druckers
    pub paper: i16,
    /// "auto" (je Seite) | "portrait" | "landscape"
    #[serde(default)]
    pub orientation: String,
    pub gray: bool,
}

/// Größe einer Seite in Punkt (nach Drehung) für die Platzierung auf dem Papier
#[cfg_attr(not(windows), allow(dead_code))]
pub struct PageSize {
    pub w: f32,
    pub h: f32,
}

/// Wo und wie groß die Seite auf dem Blatt landet (Geräteeinheiten).
/// Getrennt von Windows, damit es unter allen Systemen testbar ist.
#[allow(clippy::too_many_arguments)]
#[cfg_attr(not(windows), allow(dead_code))]
pub fn place(page: &PageSize, scale: &str, dpi_x: f32, dpi_y: f32, printable_w: f32, printable_h: f32, paper_w: f32, paper_h: f32, offset_x: f32, offset_y: f32) -> (i32, i32, i32, i32) {
    let actual_w = page.w / 72.0 * dpi_x;
    let actual_h = page.h / 72.0 * dpi_y;
    let fit = (printable_w / actual_w).min(printable_h / actual_h);
    let factor = match scale {
        "actual" => 1.0,
        "shrink" => fit.min(1.0),
        _ => fit,
    };
    let w = actual_w * factor;
    let h = actual_h * factor;
    let (x, y) = if factor == 1.0 {
        // tatsächliche Größe: mittig auf dem ganzen Blatt (maßstabsgetreu)
        ((paper_w - w) / 2.0 - offset_x, (paper_h - h) / 2.0 - offset_y)
    } else {
        ((printable_w - w) / 2.0, (printable_h - h) / 2.0)
    };
    (x.round() as i32, y.round() as i32, w.round() as i32, h.round() as i32)
}

#[cfg(windows)]
pub use win::*;

#[cfg(windows)]
mod win {
    use super::*;
    use crate::engine::Engine;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::Graphics::Printing::*;
    use windows::Win32::Storage::Xps::*;

    const FPDF_ANNOT: i32 = 0x01;
    const FPDF_GRAYSCALE: i32 = 0x08;
    const FPDF_PRINTING: i32 = 0x800;

    /// im Eigenschaften-Dialog gewählte Einstellungen je Drucker (für diese Sitzung)
    static DEVMODES: Mutex<Option<HashMap<String, Vec<u8>>>> = Mutex::new(None);

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn from_wide(p: PWSTR) -> String {
        if p.is_null() {
            return String::new();
        }
        unsafe { p.to_string().unwrap_or_default() }
    }

    pub fn printers() -> Result<Vec<Printer>, String> {
        unsafe {
            let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
            let (mut needed, mut count) = (0u32, 0u32);
            let _ = EnumPrintersW(flags, PCWSTR::null(), 4, None, &mut needed, &mut count);
            let mut buf = vec![0u8; needed as usize];
            if needed > 0 {
                EnumPrintersW(flags, PCWSTR::null(), 4, Some(&mut buf), &mut needed, &mut count).map_err(|e| format!("Drucker konnten nicht gelesen werden: {e}"))?;
            }
            let list = std::slice::from_raw_parts(buf.as_ptr() as *const PRINTER_INFO_4W, count as usize);
            let default = default_printer();
            Ok(list
                .iter()
                .map(|p| {
                    let name = from_wide(p.pPrinterName);
                    Printer { default: Some(&name) == default.as_ref(), name }
                })
                .collect())
        }
    }

    fn default_printer() -> Option<String> {
        unsafe {
            let mut len = 0u32;
            let _ = GetDefaultPrinterW(None, &mut len);
            if len == 0 {
                return None;
            }
            let mut buf = vec![0u16; len as usize];
            if !GetDefaultPrinterW(Some(PWSTR(buf.as_mut_ptr())), &mut len).as_bool() {
                return None;
            }
            Some(String::from_utf16_lossy(&buf[..(len as usize).saturating_sub(1)]))
        }
    }

    struct PrinterHandle(PRINTER_HANDLE);
    impl Drop for PrinterHandle {
        fn drop(&mut self) {
            unsafe {
                let _ = ClosePrinter(self.0);
            }
        }
    }

    fn open(name: &str) -> Result<PrinterHandle, String> {
        let w = wide(name);
        let mut h = PRINTER_HANDLE::default();
        unsafe { OpenPrinterW(PCWSTR(w.as_ptr()), &mut h, None) }.map_err(|e| format!("Drucker „{name}“ nicht erreichbar: {e}"))?;
        Ok(PrinterHandle(h))
    }

    /// Einstellungen des Druckers (aus dem Eigenschaften-Dialog oder Standard)
    fn devmode(name: &str) -> Result<Vec<u8>, String> {
        if let Some(d) = DEVMODES.lock().unwrap().as_ref().and_then(|m| m.get(name).cloned()) {
            return Ok(d);
        }
        let h = open(name)?;
        let w = wide(name);
        unsafe {
            let size = DocumentPropertiesW(None, h.0, PCWSTR(w.as_ptr()), None, None, 0);
            if size <= 0 {
                return Err("Druckereinstellungen nicht lesbar".into());
            }
            let mut buf = vec![0u8; size as usize];
            let r = DocumentPropertiesW(None, h.0, PCWSTR(w.as_ptr()), Some(buf.as_mut_ptr() as *mut DEVMODEW), None, DM_OUT_BUFFER.0);
            if r < 0 {
                return Err("Druckereinstellungen nicht lesbar".into());
            }
            Ok(buf)
        }
    }

    /// Eigenschaften-Dialog des Druckertreibers (Duplex, Fach, Farbe …)
    pub fn properties(name: &str, parent: isize) -> Result<bool, String> {
        let current = devmode(name)?;
        let h = open(name)?;
        let w = wide(name);
        let mut out = vec![0u8; current.len().max(4096)];
        let hwnd = if parent != 0 { Some(HWND(parent as *mut _)) } else { None };
        let r = unsafe {
            DocumentPropertiesW(
                hwnd,
                h.0,
                PCWSTR(w.as_ptr()),
                Some(out.as_mut_ptr() as *mut DEVMODEW),
                Some(current.as_ptr() as *const DEVMODEW),
                (DM_IN_PROMPT | DM_IN_BUFFER | DM_OUT_BUFFER).0,
            )
        };
        if r == 1 {
            // IDOK
            out.truncate(current.len().max(out.len()));
            DEVMODES.lock().unwrap().get_or_insert_with(HashMap::new).insert(name.to_string(), out);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn info(name: &str) -> Result<PrinterInfo, String> {
        let dm = devmode(name)?;
        let w = wide(name);
        let dev = PCWSTR(w.as_ptr());
        let dmp = Some(dm.as_ptr() as *const DEVMODEW);
        unsafe {
            let n = DeviceCapabilitiesW(dev, PCWSTR::null(), DC_PAPERS, None, dmp);
            let mut papers = Vec::new();
            if n > 0 {
                let n = n as usize;
                let mut ids = vec![0u16; n];
                DeviceCapabilitiesW(dev, PCWSTR::null(), DC_PAPERS, Some(PWSTR(ids.as_mut_ptr())), dmp);
                let mut names = vec![0u16; n * 64];
                DeviceCapabilitiesW(dev, PCWSTR::null(), DC_PAPERNAMES, Some(PWSTR(names.as_mut_ptr())), dmp);
                let mut sizes = vec![0i32; n * 2]; // POINT in 0,1 mm
                DeviceCapabilitiesW(dev, PCWSTR::null(), DC_PAPERSIZE, Some(PWSTR(sizes.as_mut_ptr() as *mut u16)), dmp);
                for i in 0..n {
                    let raw = &names[i * 64..i * 64 + 64];
                    let end = raw.iter().position(|c| *c == 0).unwrap_or(64);
                    papers.push(Paper {
                        id: ids[i] as i16,
                        name: String::from_utf16_lossy(&raw[..end]),
                        w: sizes[i * 2] as f32 / 10.0,
                        h: sizes[i * 2 + 1] as f32 / 10.0,
                    });
                }
            }
            let d = &*(dm.as_ptr() as *const DEVMODEW);
            Ok(PrinterInfo { papers, paper: d.Anonymous1.Anonymous1.dmPaperSize })
        }
    }

    impl Engine {
        /// Seiten eines geöffneten Dokuments drucken
        pub fn print(&mut self, doc: u32, job: &PrintJob, sizes: &[PageSize]) -> Result<(), String> {
            let mut dm = devmode(&job.printer)?;
            let w = wide(&job.printer);
            let title = wide(&job.title);
            unsafe {
                {
                    let d = &mut *(dm.as_mut_ptr() as *mut DEVMODEW);
                    d.Anonymous1.Anonymous1.dmCopies = job.copies.max(1);
                    d.dmCollate = if job.collate { DMCOLLATE_TRUE } else { DMCOLLATE_FALSE };
                    d.dmFields |= DM_COPIES | DM_COLLATE;
                    if job.paper > 0 {
                        d.Anonymous1.Anonymous1.dmPaperSize = job.paper;
                        d.dmFields |= DM_PAPERSIZE;
                    }
                    if job.gray {
                        d.dmColor = DMCOLOR_MONOCHROME;
                        d.dmFields |= DM_COLOR;
                    }
                    d.dmFields |= DM_ORIENTATION;
                }
                let dc = CreateDCW(PCWSTR(wide("WINSPOOL").as_ptr()), PCWSTR(w.as_ptr()), PCWSTR::null(), Some(dm.as_ptr() as *const DEVMODEW));
                if dc.is_invalid() {
                    return Err(format!("Drucker „{}“ konnte nicht geöffnet werden", job.printer));
                }
                let info = DOCINFOW { cbSize: std::mem::size_of::<DOCINFOW>() as i32, lpszDocName: PCWSTR(title.as_ptr()), ..Default::default() };
                if StartDocW(dc, &info) <= 0 {
                    let _ = DeleteDC(dc);
                    return Err("Druckauftrag konnte nicht gestartet werden".into());
                }
                let flags = FPDF_ANNOT | FPDF_PRINTING | if job.gray { FPDF_GRAYSCALE } else { 0 };
                let mut failed: Option<String> = None;
                for (k, &index) in job.pages.iter().enumerate() {
                    let size = &sizes[k];
                    // Hoch-/Querformat: fest gewählt oder je Seite
                    {
                        let landscape = match job.orientation.as_str() {
                            "portrait" => false,
                            "landscape" => true,
                            _ => size.w > size.h,
                        };
                        let d = &mut *(dm.as_mut_ptr() as *mut DEVMODEW);
                        d.Anonymous1.Anonymous1.dmOrientation = if landscape { DMORIENT_LANDSCAPE as i16 } else { DMORIENT_PORTRAIT as i16 };
                    }
                    ResetDCW(dc, dm.as_ptr() as *const DEVMODEW);
                    if StartPage(dc) <= 0 {
                        failed = Some("Seite konnte nicht an den Drucker gesendet werden".into());
                        break;
                    }
                    let cap = |i| GetDeviceCaps(Some(dc), i) as f32;
                    let (x, y, pw, ph) = place(
                        size,
                        &job.scale,
                        cap(LOGPIXELSX),
                        cap(LOGPIXELSY),
                        cap(HORZRES),
                        cap(VERTRES),
                        cap(PHYSICALWIDTH),
                        cap(PHYSICALHEIGHT),
                        cap(PHYSICALOFFSETX),
                        cap(PHYSICALOFFSETY),
                    );
                    match self.page(doc, index) {
                        Ok(page) => self.bindings().FPDF_RenderPage(dc, page, x, y, pw, ph, 0, flags),
                        Err(e) => failed = Some(e),
                    }
                    EndPage(dc);
                    if failed.is_some() {
                        break;
                    }
                }
                if failed.is_some() {
                    AbortDoc(dc);
                } else {
                    EndDoc(dc);
                }
                let _ = DeleteDC(dc);
                match failed {
                    Some(e) => Err(e),
                    None => Ok(()),
                }
            }
        }
    }
}

#[cfg(not(windows))]
mod other {
    use super::*;
    pub fn printers() -> Result<Vec<Printer>, String> {
        Ok(vec![])
    }
    pub fn info(_name: &str) -> Result<PrinterInfo, String> {
        Err("Drucken ist nur unter Windows verfügbar".into())
    }
    pub fn properties(_name: &str, _parent: isize) -> Result<bool, String> {
        Err("Drucken ist nur unter Windows verfügbar".into())
    }
}
#[cfg(not(windows))]
pub use other::*;

#[cfg(test)]
mod tests {
    use super::*;

    // A4-Drucker mit 600 dpi, 4 mm unbedruckbarer Rand
    const DPI: f32 = 600.0;
    fn mm(v: f32) -> f32 {
        v / 25.4 * DPI
    }

    #[test]
    fn tatsaechliche_groesse_ist_massstabsgetreu() {
        let a4 = PageSize { w: 595.28, h: 841.89 };
        let (_, _, w, h) = place(&a4, "actual", DPI, DPI, mm(202.0), mm(289.0), mm(210.0), mm(297.0), mm(4.0), mm(4.0));
        assert!((w as f32 - mm(210.0)).abs() < 2.0);
        assert!((h as f32 - mm(297.0)).abs() < 2.0);
    }

    #[test]
    fn a3_plan_wird_auf_a4_eingepasst() {
        let a3 = PageSize { w: 841.89, h: 1190.55 };
        let (x, y, w, h) = place(&a3, "fit", DPI, DPI, mm(202.0), mm(289.0), mm(210.0), mm(297.0), mm(4.0), mm(4.0));
        assert!(w as f32 <= mm(202.0) + 1.0 && h as f32 <= mm(289.0) + 1.0);
        assert!(x >= 0 && y >= 0);
    }

    #[test]
    fn verkleinern_vergroessert_nicht() {
        let a5 = PageSize { w: 419.53, h: 595.28 };
        let (_, _, w, _) = place(&a5, "shrink", DPI, DPI, mm(202.0), mm(289.0), mm(210.0), mm(297.0), mm(4.0), mm(4.0));
        assert!((w as f32 - mm(148.0)).abs() < 2.0);
    }
}
