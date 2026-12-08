//! Anbindung an das Bauportal: Plan laden, Skizzenstriche lesen und schreiben.
//! Die Anfragen laufen hier (nicht im Webview), damit weder CORS noch eine fremde Herkunft dazwischenkommt.
//! Erlaubt sind nur https-Adressen (zum Ausprobieren auch http://localhost).

use std::sync::OnceLock;

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder()
            .user_agent(concat!("PDF-Editor/", env!("CARGO_PKG_VERSION")))
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .expect("HTTP-Client")
    })
}

/// nur sichere Adressen (oder der eigene Rechner zum Testen)
pub fn checked(url: &str) -> Result<reqwest::Url, String> {
    let u = reqwest::Url::parse(url).map_err(|_| "Ungültige Adresse".to_string())?;
    let local = matches!(u.host_str(), Some("localhost") | Some("127.0.0.1"));
    match u.scheme() {
        "https" => Ok(u),
        "http" if local => Ok(u),
        _ => Err("Nur https-Adressen sind erlaubt".into()),
    }
}

/// Fehler als „Status|Meldung“: Meldung des Bauportals ({ fehler: "…" }) oder der HTTP-Status.
/// Der Status vorne lässt den Editor z. B. eine getrennte Verbindung (401) erkennen.
async fn failure(r: reqwest::Response) -> String {
    let status = r.status();
    let text = r.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v.get("fehler").and_then(|f| f.as_str()).map(str::to_string))
        .unwrap_or_else(|| format!("Bauportal antwortet mit {status}"));
    format!("{}|{msg}", status.as_u16())
}

pub async fn bytes(url: &str) -> Result<Vec<u8>, String> {
    let r = client().get(checked(url)?).send().await.map_err(|e| format!("Bauportal nicht erreichbar: {e}"))?;
    if !r.status().is_success() {
        return Err(failure(r).await);
    }
    Ok(r.bytes().await.map_err(|e| e.to_string())?.to_vec())
}

/// token: Schlüssel eines verbundenen Editors (Kopf „Authorization: Bearer …“)
pub async fn json(method: &str, url: &str, body: Option<serde_json::Value>, token: Option<&str>) -> Result<serde_json::Value, String> {
    let m = match method {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "DELETE" => reqwest::Method::DELETE,
        _ => return Err("Methode nicht erlaubt".into()),
    };
    let mut req = client().request(m, checked(url)?);
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    if let Some(b) = body {
        req = req.json(&b);
    }
    let r = req.send().await.map_err(|e| format!("Bauportal nicht erreichbar: {e}"))?;
    if !r.status().is_success() {
        return Err(failure(r).await);
    }
    r.json().await.map_err(|e| format!("Unerwartete Antwort des Bauportals: {e}"))
}

#[cfg(test)]
mod tests {
    use super::checked;
    #[test]
    fn nur_sichere_adressen() {
        assert!(checked("https://bauportal.knauff.info/pdfeditor/x").is_ok());
        assert!(checked("http://localhost:8000/x").is_ok());
        assert!(checked("http://bauportal.knauff.info/x").is_err());
        assert!(checked("file:///c:/x").is_err());
        assert!(checked("javascript:alert(1)").is_err());
    }
}
