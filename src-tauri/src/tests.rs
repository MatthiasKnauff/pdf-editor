use crate::engine::EngineHandle;

/// PDFium lässt sich nur einmal pro Prozess laden: alle Tests teilen sich eine Engine
fn engine() -> EngineHandle {
    static E: std::sync::OnceLock<EngineHandle> = std::sync::OnceLock::new();
    E.get_or_init(|| {
        let dir = std::env::var("PDFIUM_DIR").expect("PDFIUM_DIR setzen (Ordner mit pdfium-Bibliothek)");
        EngineHandle::start(vec![dir.into()]).expect("Engine startet")
    })
    .clone()
}

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn px(buf: &[u8], w: i32, x: i32, y: i32) -> [u8; 4] {
    let i = ((y * w + x) * 4) as usize;
    [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
}

#[test]
fn gedrehte_seite_mit_cropbox() {
    let e = engine();
    let bytes = fixture("rotated.pdf");
    let info = e.run_blocking(move |en| en.open(bytes, None)).unwrap();
    assert_eq!(info.pages.len(), 2);
    let p = &info.pages[0];
    assert_eq!(p.rotate, 90);
    assert_eq!(p.bbox, [100.0, 50.0, 300.0, 200.0]);
    let doc = info.doc;

    // Gesamtdrehung 90°: Anzeige 150 x 200, Quadrat bei x,y 10..30
    let img = e.run_blocking(move |en| en.render(doc, 0, 150, 200, 0, 0, 0, 150, 200, false)).unwrap();
    assert!(px(&img, 150, 20, 20)[0] < 50, "Quadrat erwartet");
    assert!(px(&img, 150, 20, 60)[0] > 200, "weiß erwartet");

    // zusätzliche Drehung 90° -> gesamt 180°: Anzeige 200 x 150, Quadrat bei x 170..190, y 10..30
    let img = e.run_blocking(move |en| en.render(doc, 0, 200, 150, 1, 0, 0, 200, 150, false)).unwrap();
    assert!(px(&img, 200, 180, 20)[0] < 50, "Quadrat nach Drehung erwartet");
    assert!(px(&img, 200, 20, 20)[0] > 200);

    // Kachel: Ausschnitt ab 170/10, Größe 20 -> Quadrat füllt die Kachel
    let img = e.run_blocking(move |en| en.render(doc, 0, 200, 150, 1, 170, 10, 20, 20, false)).unwrap();
    assert!(px(&img, 20, 10, 10)[0] < 50, "Kachel trifft Quadrat");
}

#[test]
fn text_mit_positionen() {
    let e = engine();
    let bytes = fixture("rotated.pdf");
    let info = e.run_blocking(move |en| en.open(bytes, None)).unwrap();
    let doc = info.doc;
    let runs = e.run_blocking(move |en| en.text(doc, 0)).unwrap();
    let r = runs.iter().find(|r| r.text == "Hallo Welt").expect("Text gefunden");
    assert!((r.origin[0] - 150.0).abs() < 0.5 && (r.origin[1] - 150.0).abs() < 0.5);
    assert!((r.size - 12.0).abs() < 0.1);
    assert_eq!(r.xs.len(), r.text.chars().count());
    assert!(r.font.contains("Helvetica"));
}

#[test]
fn falsches_pdf() {
    let e = engine();
    let err = e.run_blocking(|en| en.open(b"kein pdf".to_vec(), None)).err().unwrap();
    assert!(err.contains("kein gültiges PDF"));
}
