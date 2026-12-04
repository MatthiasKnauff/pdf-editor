# PDF-Editor

PDF-Viewer und -Editor für Windows – mit Zusatzfunktionen für Architekten (Maßstab, Messen, Planvergleich).

## Funktionen

**Register:** mehrere PDFs gleichzeitig offen, je eigener Zoom und eigenes Rückgängig; Doppelklick auf eine PDF öffnet sie als neues Register im laufenden Programm

**Ansehen:** schnelle Darstellung mit PDFium (Engine aus Google Chrome), Kacheln für große Pläne, Zoom, Miniaturen, Suche, Text markieren/kopieren, Drucken

**Bearbeiten:** Text ändern, Textfeld, Kommentar, Textmarker, Freihand, Linie, Pfeil, Rechteck, Ellipse, Stempel, Unterschrift, Bild

**Seiten:** drehen, löschen, per Drag & Drop umsortieren, leere Seite, Seiten aus anderen PDFs einfügen, zusammenfügen, teilen, extrahieren

**Formulare:** direkt auf der Seite ausfüllen

**Werkzeuge:** Texterkennung (OCR, Deutsch/Englisch, offline)

**Datei-Seite wie Office:** Informationen und Eigenschaften, Öffnen (zuletzt verwendet), Speichern, Exportieren (flach, Bilder), Kennwortschutz (AES-256), Einstellungen, Hilfe mit Tastenkürzeln

**Anmerkungen:** werden als echte PDF-Anmerkungen gespeichert (in Acrobat, Edge usw. sichtbar und bearbeitbar), Anmerkungen anderer Programme werden übernommen

**Seitenleiste:** Seiten, Lesezeichen, Kommentare, Ebenen, Anhänge · **Rechtsklick-Menüs** auf Seiten und Anmerkungen

**Absturzschutz:** geänderte Dokumente werden regelmäßig gesichert (Intervall in den Einstellungen) und nach einem Absturz zur Wiederherstellung angeboten; kennwortgeschützte Dokumente werden nicht gesichert. Fehler landen im Fehlerprotokoll (Datei › Über)

**Automatische Updates:** beim Start (abschaltbar) und über Datei › Über › Nach Updates suchen

**Bauportal:** Pläne aus dem Bauportal (und dem Partnerportal) mit „Im PDF-Editor“ öffnen und hier kommentieren – Stift, Marker, Pfeil, Rechteck, Kreis, Wolke, Haken, Kreuz und Text gehen sofort als Skizzenstriche ins Bauportal, die Striche der anderen erscheinen nach wenigen Sekunden (nur ansehen). Der Link `pdfeditor://open?u=…` enthält einen Schlüssel nur für diesen einen Plan; Messungen, Stempel usw. bleiben im Editor

**Bauportal in der Seitenleiste:** einmal verbinden (im Browser mit Prüfzahl bestätigen), dann Projekt wählen: oben die aktuellen Pläne (neuester Stand je Plan), darunter ältere Stände, dann alle Dateien des Projektordners; PDFs öffnen sich per Doppelklick; Einladungen zum Skizzieren erscheinen als Hinweis mit „Öffnen“. Die Verbindung gilt 30 Tage ab der letzten Nutzung und lässt sich im Bauportal unter „Mein Konto“ trennen. Verbunden fragen auch Öffnen, Zusammenfügen, PDF einfügen und der Planvergleich das Bauportal (dort: andere Stände desselben Plans zuerst); Einfügen und Planvergleich nehmen auch ein anderes geöffnetes Register.

**Altes Bauportal (vorläufig):** in der PDF-Ansicht ⋯ → „Im PDF-Editor öffnen“ – Skizzen gehen wie beim Neuaufbau hin und her; der Link gilt einen Arbeitstag.

**Plan:** Maßstab je Seite (1:1 … 1:5000 oder kalibrieren), Längen- und Flächenmessung (mit Umfang), Planvergleich alter/neuer Stand

## Tastenkürzel

| Taste | Funktion |
|---|---|
| Strg+O / Strg+S / Strg+Umschalt+S | Öffnen / Speichern / Speichern unter |
| Strg+P | Drucken |
| Strg+Tab / Strg+W | Nächstes Register / Register schließen |
| Strg+Z / Strg+Y | Rückgängig / Wiederholen |
| Strg+F, F3 | Suchen, nächster Treffer |
| Strg + Mausrad, Strg++ / Strg+− / Strg+0 | Zoom / ganze Seite |
| Leertaste halten | Ansicht verschieben |
| V, H, E, T, M | Auswählen, Verschieben, Text ändern, Textfeld, Messen |
| Entf | Gewählte Anmerkung löschen |

## Text ändern

Der Text wird direkt im Seiteninhalt geändert (über PDFium) – der alte Text ist danach wirklich aus der Datei entfernt. Schrift in dieser Reihenfolge:

1. **Originalschrift aus dem PDF**, wenn sie alle Zeichen enthält (Größe, Farbe, Position, Drehung bleiben)
2. **dieselbe Schrift aus Windows**, wenn das PDF nur eine Teilmenge der Schrift enthält (z. B. Arial, Calibri, Times New Roman, Verdana, Segoe UI)
3. **ähnliche Schrift** (serifenlos / mit Serifen / Festbreite, fett/kursiv wie das Original)

Nach jeder Änderung zeigt das Programm an, welche Schrift verwendet wurde.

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

### Signaturen (GitHub-Secrets)

| Secret | Zweck |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | signiert die Update-Dateien; ohne diesen Schlüssel gibt es keine `latest.json` und keine automatischen Updates |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Kennwort dazu (leer lassen, wenn keins) |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` | Code-Signatur-Zertifikat (PFX als Base64) – vorbereitet, wird nur genutzt, wenn vorhanden |

Builds laufen über GitHub Actions: jeder Push auf `main` erzeugt einen Test-Installer `PDF-Editor_<Version>_x64-setup.exe` (Artefakt), eine veröffentlichte Release bekommt den Installer angehängt.
