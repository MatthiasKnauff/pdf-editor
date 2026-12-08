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
    std::fs::read(format!("{}/../../tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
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

use crate::textedit::TextEdit;

fn edit_and_reload(file: &str, find: &str, new_text: &str) -> (String, Vec<String>) {
    edit_and_reload_color(file, find, new_text, None)
}

fn edit_and_reload_color(file: &str, find: &str, new_text: &str, color: Option<&str>) -> (String, Vec<String>) {
    let e = engine();
    let bytes = fixture(file);
    let info = e.run_blocking(move |en| en.open(bytes, None)).unwrap();
    let doc = info.doc;
    let runs = e.run_blocking(move |en| en.text(doc, 0)).unwrap();
    let r = runs.iter().find(|r| r.text == find).expect("Textstück gefunden");
    let edit = TextEdit { id: "e1".into(), page: 0, start: r.start, count: r.count, original: r.text.clone(), text: new_text.into(), color: color.map(str::to_string) };
    let (copy, res) = e
        .run_blocking(move |en| {
            let c = en.clone_doc(doc)?;
            let r = en.apply_edits(c.doc, vec![edit])?;
            Ok((c.doc, r))
        })
        .unwrap();
    let how = res[0].how.clone();
    let saved = e.run_blocking(move |en| en.save(copy)).unwrap();
    let again = e.run_blocking(move |en| en.open(saved, None)).unwrap().doc;
    let texts = e.run_blocking(move |en| en.text(again, 0)).unwrap().into_iter().map(|r| r.text).collect();
    (how, texts)
}

#[test]
fn text_aendern_mehrzeilig_und_farbig() {
    // Enter im Editor: weitere Zeilen werden eigene Textobjekte darunter; die gewählte Farbe gilt für alle Zeilen
    let (how, texts) = edit_and_reload_color("rotated.pdf", "Hallo Welt", "Hallo Essen\nzweite Zeile\n\ndritte", Some("#c92a2a"));
    assert_eq!(how, "original");
    for t in ["Hallo Essen", "zweite Zeile", "dritte"] {
        assert!(texts.iter().any(|x| x == t), "{t} fehlt: {texts:?}");
    }
}

#[test]
fn text_aendern_standardschrift() {
    let (how, texts) = edit_and_reload("rotated.pdf", "Hallo Welt", "Hallo Essen-Rüttenscheid");
    assert_eq!(how, "original");
    assert!(texts.contains(&"Hallo Essen-Rüttenscheid".to_string()), "{texts:?}");
    assert!(!texts.iter().any(|t| t.contains("Welt")), "alter Text muss weg sein: {texts:?}");
}

#[test]
fn text_aendern_teilschrift_mit_vorhandenen_zeichen() {
    let (how, texts) = edit_and_reload("subset.pdf", "Planstand Erdgeschoss", "Planstand Zweigeschoss");
    assert_eq!(how, "original");
    assert!(texts.contains(&"Planstand Zweigeschoss".to_string()), "{texts:?}");
    assert!(texts.contains(&"Zweite Zeile bleibt".to_string()));
}

#[test]
fn text_aendern_teilschrift_fehlende_zeichen_systemschrift() {
    let (how, texts) = edit_and_reload("subset.pdf", "Planstand Erdgeschoss", "Planstand Öko-Quartier");
    assert_eq!(how, "system", "gleiche Schrift aus dem System erwartet");
    assert!(texts.contains(&"Planstand Öko-Quartier".to_string()), "{texts:?}");
    assert!(!texts.iter().any(|t| t.contains("Erdgeschoss")));
}

#[test]
fn ersatzschrift_nur_einmal_eingebettet() {
    let e = engine();
    let bytes = fixture("subset.pdf");
    let doc = e.run_blocking(move |en| en.open(bytes, None)).unwrap().doc;
    let runs = e.run_blocking(move |en| en.text(doc, 0)).unwrap();
    let edits: Vec<TextEdit> = runs
        .iter()
        .enumerate()
        .map(|(i, r)| TextEdit { id: format!("e{i}"), page: 0, start: r.start, count: r.count, original: r.text.clone(), text: format!("{} Qy", r.text), color: None })
        .collect();
    assert_eq!(edits.len(), 2);
    let size = e
        .run_blocking(move |en| {
            let c = en.clone_doc(doc)?;
            let r = en.apply_edits(c.doc, edits)?;
            assert!(r.iter().all(|x| x.how == "system"));
            en.save(c.doc)
        })
        .unwrap()
        .len();
    let font = std::fs::metadata("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf").unwrap().len() as usize;
    assert!(size < font * 2, "Schrift doppelt eingebettet: {size} Bytes");
}

#[test]
fn kennwortschutz_setzen_und_oeffnen() {
    let bytes = fixture("rotated.pdf");
    let p = crate::protect::Protection { user: "geheim".into(), owner: "".into(), print: true, copy: false, edit: false };
    let locked = crate::protect::protect(&bytes, &p).unwrap();
    let e = engine();
    let l2 = locked.clone();
    let err = e.run_blocking(move |en| en.open(l2, None)).err().unwrap();
    assert_eq!(err, "PASSWORD");
    let doc = e.run_blocking(move |en| en.open(locked, Some("geheim".into()))).unwrap();
    assert_eq!(doc.pages.len(), 2);
    // Schutz entfernen -> ohne Kennwort lesbar und ohne Verweis auf die alte Verschlüsselung
    let l3 = crate::protect::protect(&fixture("form.pdf"), &p).unwrap();
    let open = crate::protect::unprotect(&l3, "geheim").unwrap();
    let text = String::from_utf8_lossy(&open);
    assert!(!text.contains("/Encrypt"), "Verschlüsselungsverweis übrig");
    assert!(text.contains("/AcroForm"));
    assert!(e.run_blocking(move |en| en.open(open, None)).is_ok());
    let _ = doc;
}

#[test]
fn ausgeschaltete_ebenen_werden_nicht_gezeichnet() {
    let e = engine();
    let bytes = fixture("structure.pdf");
    let d = e.run_blocking(move |en| en.open(bytes, None)).unwrap().doc;
    let img = e.run_blocking(move |en| en.render(d, 2, 400, 300, 0, 0, 0, 400, 300, false)).unwrap();
    let red = px(&img, 400, 100, 200);
    let blue_area = px(&img, 400, 250, 200);
    assert!(red[0] > 200 && red[1] < 50, "Ebene „Möblierung“ (an) sichtbar: {red:?}");
    assert!(blue_area[0] > 200 && blue_area[2] > 200 && blue_area[1] > 200, "Ebene „Bemassung“ (aus) unsichtbar: {blue_area:?}");
}

#[test]
fn schriftgroesse_mit_textmatrix() {
    // CAD-Pläne: „1 Tf“ und Größe über die Textmatrix – das Eingabefeld beim Ändern muss trotzdem 12 pt groß sein
    let e = engine();
    let bytes = fixture("cadschrift.pdf");
    let info = e.run_blocking(move |en| en.open(bytes, None)).unwrap();
    let doc = info.doc;
    let runs = e.run_blocking(move |en| en.text(doc, 0)).unwrap();
    let groesse = |t: &str| runs.iter().find(|r| r.text == t).map(|r| r.size).unwrap();
    assert!((groesse("Normal") - 12.0).abs() < 0.1, "normal: {}", groesse("Normal"));
    assert!((groesse("Futterlager") - 12.0).abs() < 0.1, "über die Matrix: {}", groesse("Futterlager"));
}

#[test]
fn schriftgroesse_mit_seitenmatrix() {
    // Größe auch über die Seitenmatrix (cm) – sonst stand im Eingabefeld zu kleiner Text (04.12.2026, Formular aus Word)
    let e = engine();
    let bytes = fixture("ctmschrift.pdf");
    let info = e.run_blocking(move |en| en.open(bytes, None)).unwrap();
    let doc = info.doc;
    let runs = e.run_blocking(move |en| en.text(doc, 0)).unwrap();
    let groesse = |t: &str| runs.iter().find(|r| r.text == t).map(|r| r.size).unwrap_or(-1.0);
    for t in ["Normal", "Verkleinert", "Beides"] {
        assert!((groesse(t) - 12.0).abs() < 0.1, "{t}: {}", groesse(t));
    }
}
