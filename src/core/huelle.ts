// Haken für eine Hülle um den Editor (Windows-App des Bauportals, 08.12.2026). Der eigenständige Editor lässt alles, wie es ist.
import { openUrl } from "@tauri-apps/plugin-opener";

export const huelleHaken = {
  /** Seite des Bauportals öffnen (z. B. „Verbinden“ bestätigen): der Editor allein im Browser, die Hülle in ihrem Bauportal-Reiter */
  adresseOeffnen: (url: string): Promise<void> => openUrl(url),
};

/** Dieses Fenster ist ein weiteres Editor-Fenster der Hülle (?fenster=1): kein Wiederherstellen, keine Update-Suche, keine
 *  Ereignisse fürs Programm – die übernimmt das Hauptfenster; geöffnet wird, was in ?link= bzw. ?pfad= steht. */
const q = new URLSearchParams(location.search);
export const zweitfenster = q.has("fenster") ? { link: q.get("link"), pfad: q.get("pfad") } : null;
