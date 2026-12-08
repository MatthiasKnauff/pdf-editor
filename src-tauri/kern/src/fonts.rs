//! Passende Systemschrift zu einer Schrift aus dem PDF finden.
//!
//! PDFs enthalten oft nur die benutzten Zeichen einer Schrift („Teilmenge“).
//! Fehlt beim Ändern ein Zeichen, nehmen wir dieselbe Schrift aus Windows,
//! sonst eine ähnliche (serifenlos / mit Serifen / Festbreite).

use std::path::{Path, PathBuf};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Sans,
    Serif,
    Mono,
}

/// Familienname aus dem PDF-Schriftnamen, z. B. "ABCDEF+Arial-BoldMT" -> "arial"
pub fn family_key(name: &str) -> String {
    let n = match name.find('+') {
        Some(i) if i == 6 => &name[7..],
        _ => name,
    };
    let base = n.split([',', '-']).next().unwrap_or(n);
    let mut k: String = base.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_lowercase();
    for suffix in ["psmt", "mt", "ps", "regular", "bold", "italic"] {
        if k.len() > suffix.len() + 2 && k.ends_with(suffix) {
            k.truncate(k.len() - suffix.len());
        }
    }
    k
}

pub fn style_from_name(name: &str) -> (bool, bool) {
    let l = name.to_lowercase();
    let bold = l.contains("bold") || l.contains("black") || l.contains("heavy") || l.contains("semibold") || l.ends_with(",b");
    let italic = l.contains("italic") || l.contains("oblique") || l.contains(",i");
    (bold, italic)
}

/// Dateinamen je Familie: [normal, fett, kursiv, fett-kursiv] (Windows-Namen; dahinter Linux-Entsprechungen für Tests)
fn table(key: &str) -> Option<[&'static [&'static str]; 4]> {
    Some(match key {
        "arial" | "helvetica" | "arialmt" | "liberationsans" => [
            &["arial.ttf", "LiberationSans-Regular.ttf"],
            &["arialbd.ttf", "LiberationSans-Bold.ttf"],
            &["ariali.ttf", "LiberationSans-Italic.ttf"],
            &["arialbi.ttf", "LiberationSans-BoldItalic.ttf"],
        ],
        "arialnarrow" => [&["arialn.ttf"], &["arialnb.ttf"], &["arialni.ttf"], &["arialnbi.ttf"]],
        "calibri" => [&["calibri.ttf"], &["calibrib.ttf"], &["calibrii.ttf"], &["calibriz.ttf"]],
        "calibrilight" => [&["calibril.ttf"], &["calibrib.ttf"], &["calibrili.ttf"], &["calibriz.ttf"]],
        "timesnewroman" | "times" | "timesroman" | "timesnewromanps" | "liberationserif" => [
            &["times.ttf", "LiberationSerif-Regular.ttf"],
            &["timesbd.ttf", "LiberationSerif-Bold.ttf"],
            &["timesi.ttf", "LiberationSerif-Italic.ttf"],
            &["timesbi.ttf", "LiberationSerif-BoldItalic.ttf"],
        ],
        "couriernew" | "courier" | "liberationmono" => [
            &["cour.ttf", "LiberationMono-Regular.ttf"],
            &["courbd.ttf", "LiberationMono-Bold.ttf"],
            &["couri.ttf", "LiberationMono-Italic.ttf"],
            &["courbi.ttf", "LiberationMono-BoldItalic.ttf"],
        ],
        "verdana" => [&["verdana.ttf"], &["verdanab.ttf"], &["verdanai.ttf"], &["verdanaz.ttf"]],
        "tahoma" => [&["tahoma.ttf"], &["tahomabd.ttf"], &["tahoma.ttf"], &["tahomabd.ttf"]],
        "segoeui" => [&["segoeui.ttf"], &["segoeuib.ttf"], &["segoeuii.ttf"], &["segoeuiz.ttf"]],
        "georgia" => [&["georgia.ttf"], &["georgiab.ttf"], &["georgiai.ttf"], &["georgiaz.ttf"]],
        "trebuchetms" | "trebuchet" => [&["trebuc.ttf"], &["trebucbd.ttf"], &["trebucit.ttf"], &["trebucbi.ttf"]],
        "consolas" => [&["consola.ttf"], &["consolab.ttf"], &["consolai.ttf"], &["consolaz.ttf"]],
        "centurygothic" => [&["GOTHIC.TTF"], &["GOTHICB.TTF"], &["GOTHICI.TTF"], &["GOTHICBI.TTF"]],
        "garamond" => [&["GARA.TTF"], &["GARABD.TTF"], &["GARAIT.TTF"], &["GARABD.TTF"]],
        "bookantiqua" => [&["BKANT.TTF"], &["ANTQUAB.TTF"], &["ANTQUAI.TTF"], &["ANTQUABI.TTF"]],
        "palatinolinotype" | "palatino" => [&["pala.ttf"], &["palab.ttf"], &["palai.ttf"], &["palabi.ttf"]],
        "franklingothicmedium" => [&["framd.ttf"], &["framd.ttf"], &["framdit.ttf"], &["framdit.ttf"]],
        "dejavusans" => [&["DejaVuSans.ttf"], &["DejaVuSans-Bold.ttf"], &["DejaVuSans-Oblique.ttf"], &["DejaVuSans-BoldOblique.ttf"]],
        _ => return None,
    })
}

fn generic(kind: Kind) -> &'static str {
    match kind {
        Kind::Sans => "arial",
        Kind::Serif => "timesnewroman",
        Kind::Mono => "couriernew",
    }
}

pub fn font_dirs() -> Vec<PathBuf> {
    let mut v = Vec::new();
    if let Ok(w) = std::env::var("WINDIR") {
        v.push(Path::new(&w).join("Fonts"));
    }
    if let Ok(l) = std::env::var("LOCALAPPDATA") {
        v.push(Path::new(&l).join("Microsoft").join("Windows").join("Fonts"));
    }
    for d in ["/usr/share/fonts/truetype/liberation", "/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/truetype/msttcorefonts"] {
        v.push(PathBuf::from(d));
    }
    v
}

fn find_file(names: &[&str], dirs: &[PathBuf]) -> Option<PathBuf> {
    for d in dirs {
        let Ok(entries) = std::fs::read_dir(d) else { continue };
        let files: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
        for n in names {
            if let Some(p) = files.iter().find(|p| p.file_name().and_then(|f| f.to_str()).map(|f| f.eq_ignore_ascii_case(n)).unwrap_or(false)) {
                return Some(p.clone());
            }
        }
    }
    None
}

/// Systemschrift-Datei für eine PDF-Schrift. Liefert (Pfad, true = gleiche Familie gefunden)
pub fn system_font(pdf_name: &str, kind: Kind, bold: bool, italic: bool) -> Option<(PathBuf, bool)> {
    let dirs = font_dirs();
    let style = match (bold, italic) {
        (false, false) => 0,
        (true, false) => 1,
        (false, true) => 2,
        (true, true) => 3,
    };
    let key = family_key(pdf_name);
    if let Some(t) = table(&key) {
        if let Some(p) = find_file(t[style], &dirs).or_else(|| find_file(t[0], &dirs)) {
            return Some((p, true));
        }
    }
    let t = table(generic(kind))?;
    find_file(t[style], &dirs).or_else(|| find_file(t[0], &dirs)).map(|p| (p, false))
}

pub fn standard_font(kind: Kind, bold: bool, italic: bool) -> &'static str {
    match (kind, bold, italic) {
        (Kind::Sans, false, false) => "Helvetica",
        (Kind::Sans, true, false) => "Helvetica-Bold",
        (Kind::Sans, false, true) => "Helvetica-Oblique",
        (Kind::Sans, true, true) => "Helvetica-BoldOblique",
        (Kind::Serif, false, false) => "Times-Roman",
        (Kind::Serif, true, false) => "Times-Bold",
        (Kind::Serif, false, true) => "Times-Italic",
        (Kind::Serif, true, true) => "Times-BoldItalic",
        (Kind::Mono, false, false) => "Courier",
        (Kind::Mono, true, false) => "Courier-Bold",
        (Kind::Mono, false, true) => "Courier-Oblique",
        (Kind::Mono, true, true) => "Courier-BoldOblique",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn familien_aus_pdf_namen() {
        assert_eq!(family_key("ABCDEF+Arial-BoldMT"), "arial");
        assert_eq!(family_key("TimesNewRomanPSMT"), "timesnewroman");
        assert_eq!(family_key("Calibri,Bold"), "calibri");
        assert_eq!(family_key("Helvetica"), "helvetica");
        assert_eq!(style_from_name("ABCDEF+Arial-BoldItalicMT"), (true, true));
    }
}
