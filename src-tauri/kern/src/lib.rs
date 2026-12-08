mod engine;
mod fonts;
mod log;
mod print;
mod portal;
mod protect;
mod textedit;

use engine::{DocInfo, EngineHandle, TextRun};
use percent_encoding::percent_decode_str;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Emitter, Manager};

fn header(request: &Request<'_>, name: &str) -> Option<String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|v| percent_decode_str(v).decode_utf8_lossy().to_string())
}

fn raw_body(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(data) => Ok(data.clone()),
        _ => Err("Keine Binärdaten erhalten".into()),
    }
}

/// Datei vollständig lesen und als Binärdaten an die Oberfläche geben.
#[tauri::command]
async fn read_file(path: String) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || std::fs::read(&path))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
        .map_err(|e| format!("Datei konnte nicht gelesen werden: {e}"))
}

/// Binärdaten speichern. Pfad URL-kodiert im Header „path“, Daten als roher Body.
#[tauri::command]
async fn write_file(request: Request<'_>) -> Result<(), String> {
    let path = header(&request, "path").ok_or("Kein Speicherpfad angegeben")?;
    let data = raw_body(&request)?;
    tauri::async_runtime::spawn_blocking(move || {
        // erst Temp-Datei, dann umbenennen: kein halbes PDF bei Fehlern
        let tmp = format!("{path}.speichern.tmp");
        std::fs::write(&tmp, data).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
        std::fs::rename(&tmp, &path).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            format!("Speichern fehlgeschlagen – ist die Datei noch in einem anderen Programm geöffnet? ({e})")
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// PDF-Dateien und Bauportal-Links (pdfeditor://…) aus den Startargumenten
fn pdf_args<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|a| {
            let l = a.to_lowercase();
            l.ends_with(".pdf") || l.starts_with("pdfeditor://")
        })
        .collect()
}

// ---- Bauportal ----

#[tauri::command]
async fn portal_bytes(url: String) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(portal::bytes(&url).await?))
}

#[tauri::command]
async fn portal_json(method: String, url: String, body: Option<serde_json::Value>, token: Option<String>) -> Result<serde_json::Value, String> {
    portal::json(&method, &url, body, token.as_deref()).await
}

// ---- Automatische Sicherung (Ordner im Programmprofil) ----

fn recovery_root(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("sicherung");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// nur einfache Ordnernamen zulassen (kein Zugriff außerhalb des Sicherungsordners)
fn safe_name(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.contains("..") {
        return Err("Ungültiger Name".into());
    }
    Ok(name)
}

/// Ordner für die Sicherung eines Dokuments (wird angelegt)
#[tauri::command]
fn recovery_dir(app: tauri::AppHandle, name: String) -> Result<String, String> {
    let dir = recovery_root(&app)?.join(safe_name(&name)?);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// vorhandene Sicherungen (Ordnernamen)
#[tauri::command]
fn recovery_list(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let root = recovery_root(&app)?;
    let mut out = Vec::new();
    for e in std::fs::read_dir(root).map_err(|e| e.to_string())?.flatten() {
        if e.path().join("sicherung.json").exists() {
            out.push(e.file_name().to_string_lossy().to_string());
        }
    }
    Ok(out)
}

/// Sicherung löschen
#[tauri::command]
fn recovery_remove(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let dir = recovery_root(&app)?.join(safe_name(&name)?);
    if dir.exists() {
        std::fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Eintrag ins Fehlerprotokoll (Fehler der Oberfläche)
#[tauri::command]
fn log_write(message: String) {
    log::write(&message);
}

/// Pfad der Protokolldatei
#[tauri::command]
fn log_path() -> Option<String> {
    log::path().map(|p| p.to_string_lossy().to_string())
}

/// Windows-Benutzername (Vorgabe für den Namen bei Kommentaren)
#[tauri::command]
fn user_name() -> String {
    std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default()
}

/// PDFs, mit denen die App gestartet wurde („Öffnen mit“ / Doppelklick / mehrere Dateien).
#[tauri::command]
fn startup_files() -> Vec<String> {
    pdf_args(std::env::args())
}

/// PDF in der Engine öffnen. Daten als roher Body, Passwort optional im Header.
#[tauri::command]
async fn pdf_open(engine: tauri::State<'_, EngineHandle>, request: Request<'_>) -> Result<DocInfo, String> {
    let bytes = raw_body(&request)?;
    let password = header(&request, "password");
    engine.run(move |e| e.open(bytes, password)).await
}

#[tauri::command]
async fn pdf_close(engine: tauri::State<'_, EngineHandle>, doc: u32) -> Result<(), String> {
    engine
        .run(move |e| {
            e.close(doc);
            Ok(())
        })
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn pdf_render(
    engine: tauri::State<'_, EngineHandle>,
    doc: u32,
    page: i32,
    full_w: i32,
    full_h: i32,
    rot: i32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    print: Option<bool>,
) -> Result<Response, String> {
    let print = print.unwrap_or(false);
    engine
        .run(move |e| e.render(doc, page, full_w, full_h, rot, x, y, w, h, print))
        .await
        .map(Response::new)
}

/// Zweites Exemplar eines Dokuments öffnen und Textänderungen anwenden
#[tauri::command]
async fn pdf_edit_text(engine: tauri::State<'_, EngineHandle>, doc: u32, edits: Vec<textedit::TextEdit>) -> Result<(u32, Vec<textedit::EditResult>), String> {
    engine
        .run(move |e| {
            let info = e.clone_doc(doc)?;
            match e.apply_edits(info.doc, edits) {
                Ok(r) => Ok((info.doc, r)),
                Err(err) => {
                    e.close(info.doc);
                    Err(err)
                }
            }
        })
        .await
}

/// Dokument (mit Textänderungen) als PDF-Bytes holen
#[tauri::command]
async fn pdf_save(engine: tauri::State<'_, EngineHandle>, doc: u32) -> Result<Response, String> {
    engine.run(move |e| e.save(doc)).await.map(Response::new)
}

/// Kennwortschutz entfernen (Dokument wurde mit diesem Kennwort geöffnet). PDF als roher Body, Kennwort im Header
#[tauri::command]
async fn pdf_unprotect(request: Request<'_>) -> Result<Response, String> {
    let bytes = raw_body(&request)?;
    let password = header(&request, "password").unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || protect::unprotect(&bytes, &password))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

/// PDF mit Kennwort schützen. PDF als roher Body, Schutz als JSON im Header „protection“
#[tauri::command]
async fn pdf_protect(request: Request<'_>) -> Result<Response, String> {
    let bytes = raw_body(&request)?;
    let p: protect::Protection = serde_json::from_str(&header(&request, "protection").ok_or("Schutzangaben fehlen")?).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || protect::protect(&bytes, &p))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

// ---- Drucken ----

#[tauri::command]
async fn print_printers() -> Result<Vec<print::Printer>, String> {
    tauri::async_runtime::spawn_blocking(print::printers).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn print_info(printer: String) -> Result<print::PrinterInfo, String> {
    tauri::async_runtime::spawn_blocking(move || print::info(&printer)).await.map_err(|e| e.to_string())?
}

/// Eigenschaften-Dialog des Druckertreibers; true = geändert
#[tauri::command]
async fn print_properties(window: tauri::WebviewWindow, printer: String) -> Result<bool, String> {
    #[cfg(windows)]
    let parent = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let parent = {
        let _ = &window;
        0isize
    };
    tauri::async_runtime::spawn_blocking(move || print::properties(&printer, parent)).await.map_err(|e| e.to_string())?
}

/// fertiges PDF (mit Anmerkungen) drucken. PDF als roher Body, Auftrag als JSON im Header „job“
#[tauri::command]
async fn print_run(engine: tauri::State<'_, EngineHandle>, request: Request<'_>) -> Result<(), String> {
    let bytes = raw_body(&request)?;
    let job: print::PrintJob = serde_json::from_str(&header(&request, "job").ok_or("Druckauftrag fehlt")?).map_err(|e| e.to_string())?;
    engine
        .run(move |e| {
            let info = e.open(bytes, None)?;
            let sizes: Vec<print::PageSize> = job
                .pages
                .iter()
                .map(|&i| {
                    let p = &info.pages[i as usize];
                    let (w, h) = (p.bbox[2] - p.bbox[0], p.bbox[3] - p.bbox[1]);
                    if p.rotate % 180 != 0 { print::PageSize { w: h, h: w } } else { print::PageSize { w, h } }
                })
                .collect();
            #[cfg(windows)]
            let result = e.print(info.doc, &job, &sizes);
            #[cfg(not(windows))]
            let result: Result<(), String> = {
                let _ = &sizes;
                Err("Drucken ist nur unter Windows verfügbar".into())
            };
            e.close(info.doc);
            result
        })
        .await
}

#[tauri::command]
async fn pdf_text(engine: tauri::State<'_, EngineHandle>, doc: u32, page: i32) -> Result<Vec<TextRun>, String> {
    engine.run(move |e| e.text(doc, page)).await
}

/// Download-Handler für ein Webview: Datei in den Download-Ordner, danach Ereignis „heruntergeladen“ (Pfad, geklappt)
pub fn herunterladen<R: tauri::Runtime>(h: tauri::AppHandle<R>) -> impl Fn(tauri::Webview<R>, tauri::webview::DownloadEvent<'_>) -> bool + Send + Sync + 'static {
    move |_w, ev| {
        match ev {
            tauri::webview::DownloadEvent::Requested { destination, .. } => {
                if let Ok(ordner) = h.path().download_dir() {
                    let name = destination.file_name().map(|n| n.to_owned()).unwrap_or_else(|| "Download".into());
                    *destination = frei(ordner.join(name));
                }
            }
            tauri::webview::DownloadEvent::Finished { path, success, .. } => {
                let _ = h.emit("heruntergeladen", (path.map(|p| p.to_string_lossy().to_string()), success));
            }
            _ => {}
        }
        true
    }
}

/// Freier Dateiname: „Name.pdf“, sonst „Name (2).pdf“, „Name (3).pdf“ …
pub fn frei(p: std::path::PathBuf) -> std::path::PathBuf {
    if !p.exists() {
        return p;
    }
    let stamm = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let endung = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..).map(|i| p.with_file_name(format!("{stamm} ({i}){endung}"))).find(|q| !q.exists()).expect("unendlich viele Namen")
}

/// Plugins und Befehle des Editors – der eigenständige PDF-Editor und die Windows-App des Bauportals bauen beide darauf
/// (dieselbe PDF-Technik, ein Code). Deep-Link (pdfeditor://) und das Programmfenster setzt jedes Programm selbst.
pub fn builder() -> tauri::Builder<tauri::Wry> {
    builder_mit(&[], |_| false)
}

/// Wie `builder()`, dazu eigene Befehle eines Programms (die Windows-App des Bauportals): Befehle mit einem Namen aus `namen` gehen an
/// `eigene` (z. B. `tauri::generate_handler![…]`), alle anderen an den Editor – Tauri kennt nur einen Befehls-Verteiler je Programm.
pub fn builder_mit<F>(namen: &'static [&'static str], eigene: F) -> tauri::Builder<tauri::Wry>
where
    F: Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
{
    let editor: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> = Box::new(tauri::generate_handler![
        read_file,
        write_file,
        startup_files,
        user_name,
        log_write,
        recovery_dir,
        recovery_list,
        recovery_remove,
        portal_bytes,
        portal_json,
        log_path,
        pdf_open,
        pdf_close,
        pdf_render,
        pdf_text,
        pdf_edit_text,
        pdf_save,
        pdf_protect,
        pdf_unprotect,
        print_printers,
        print_info,
        print_properties,
        print_run
    ]);
    tauri::Builder::default()
        // Nur ein Programmfenster: weitere PDFs öffnen sich als neues Register
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let files = pdf_args(args);
            let _ = app.emit("open-files", files);
        }))
        .plugin(tauri_plugin_window_state::Builder::new().build()) // Fenstergröße und -lage merken
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(move |aufruf| if namen.contains(&aufruf.message.command()) { eigene(aufruf) } else { editor(aufruf) })
}

/// Beim Start: Fehlerprotokoll und PDF-Engine (PDFium)
pub fn einrichten(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    if let Ok(dir) = app.path().app_log_dir() {
        log::init(dir);
    }
    let mut dirs = Vec::new();
    if let Ok(d) = std::env::var("PDFIUM_DIR") {
        dirs.push(d.into());
    }
    if let Ok(d) = app.path().resource_dir() {
        dirs.push(d.join("pdfium"));
        dirs.push(d);
    }
    if let Some(d) = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf())) {
        dirs.push(d);
    }
    let engine = EngineHandle::start(dirs).map_err(|e| format!("PDF-Engine (PDFium) fehlt: {e}"))?;
    app.manage(engine);
    Ok(())
}


#[cfg(test)]
mod tests;
