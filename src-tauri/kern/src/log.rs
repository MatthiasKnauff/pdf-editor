//! Fehlerprotokoll: Fehler der Oberfläche und Abstürze des Programms in eine Datei schreiben

use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;

static LOG_FILE: OnceLock<PathBuf> = OnceLock::new();

/// Protokolldatei festlegen und Absturz-Erfassung einschalten
pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("fehlerprotokoll.txt");
    // Datei klein halten: ab 1 MB neu beginnen
    if std::fs::metadata(&path).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        let _ = std::fs::rename(&path, dir.join("fehlerprotokoll-alt.txt"));
    }
    let _ = LOG_FILE.set(path);
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write(&format!("ABSTURZ: {info}"));
        default(info);
    }));
}

pub fn path() -> Option<PathBuf> {
    LOG_FILE.get().cloned()
}

pub fn write(msg: &str) {
    eprintln!("[Protokoll] {msg}");
    let Some(p) = LOG_FILE.get() else { return };
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(f, "[{now}] v{} {msg}", env!("CARGO_PKG_VERSION"));
    }
}
