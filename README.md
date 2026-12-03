# PDF-Editor

PDF-Viewer und -Editor für Windows – mit Zusatzfunktionen für Architekten (Maßstab, Messen, Planvergleich).

## Funktionen

**Ansehen:** schnelle Darstellung mit PDFium (Engine aus Google Chrome), Kacheln für große Pläne, Zoom, Miniaturen, Suche, Text markieren/kopieren, Drucken

**Kommentieren:** Text ändern, Textfeld, Kommentar, Textmarker, Freihand, Linie, Pfeil, Rechteck, Ellipse, Stempel, Unterschrift, Bild

**Seiten:** drehen, löschen, per Drag & Drop umsortieren, leere Seite, Seiten aus anderen PDFs einfügen, zusammenfügen, teilen, extrahieren

**Formulare:** direkt auf der Seite ausfüllen

**Werkzeuge:** Texterkennung (OCR, Deutsch/Englisch, offline)

**Plan:** Maßstab je Seite (1:1 … 1:5000 oder kalibrieren), Längen- und Flächenmessung (mit Umfang), Planvergleich alter/neuer Stand

## Tastenkürzel

| Taste | Funktion |
|---|---|
| Strg+O / Strg+S / Strg+Umschalt+S | Öffnen / Speichern / Speichern unter |
| Strg+P | Drucken |
| Strg+Z / Strg+Y | Rückgängig / Wiederholen |
| Strg+F, F3 | Suchen, nächster Treffer |
| Strg + Mausrad, Strg++ / Strg+− / Strg+0 | Zoom / ganze Seite |
| Leertaste halten | Ansicht verschieben |
| V, H, E, T, M | Auswählen, Verschieben, Text ändern, Textfeld, Messen |
| Entf | Gewählte Anmerkung löschen |

## Hinweis zu „Text ändern“

Der alte Text wird weiß abgedeckt und der neue darübergeschrieben. Der ursprüngliche Text bleibt unsichtbar in der Datei und lässt sich herauskopieren – **nicht zum Schwärzen geeignet**.

## Aufbau

- `src-tauri/` – Rust: Fenster, Dateizugriff, PDF-Engine (PDFium) für Darstellung und Text
- `src/core/` – Datenmodell, Rückgängig, Geometrie, Export (pdf-lib)
- `src/view/` – Ansicht, Werkzeuge, Miniaturen
- `src/features/` – Suche, Unterschrift, Texterkennung, Planvergleich, Drucken
- `tests/` – Tests (TypeScript: `npm test`, Rust: `cargo test` mit `PDFIUM_DIR`)

## Entwickeln

```bash
npm ci
npm run tauri dev          # PDFium-Bibliothek muss erreichbar sein (PDFIUM_DIR)
```

Builds laufen über GitHub Actions: jeder Push auf `main` erzeugt einen Test-Installer `PDF-Editor_<Version>_x64-setup.exe` (Artefakt), eine veröffentlichte Release bekommt den Installer angehängt.
