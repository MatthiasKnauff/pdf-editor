// Unter Windows im Release kein zusätzliches Konsolenfenster öffnen
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Der eigenständige Bauportal PDF-Editor: die PDF-Technik aus dem Baustein „kern“, dazu pdfeditor://-Links und das Programmfenster

fn main() {
    pdf_kern::builder()
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            pdf_kern::einrichten(app)?;
            hauptfenster(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten des PDF-Editors");
}

/// Das Programmfenster aus tauri.conf.json – hier gebaut, weil nur so ein Download-Handler dazukommt: Bauportal Office lädt
/// „Herunterladen“ über einen versteckten Rahmen, das braucht im Programmfenster einen Handler (07.12.2026). Die Datei kommt in den
/// Download-Ordner (nie überschrieben: „ (2)“), danach meldet die Oberfläche sie – ein PDF öffnet sie gleich als Register.
fn hauptfenster(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let cfg = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or("Fensterangaben fehlen")?;
    tauri::WebviewWindowBuilder::from_config(app.handle(), &cfg)?.on_download(pdf_kern::herunterladen(app.handle().clone())).build()?;
    Ok(())
}

