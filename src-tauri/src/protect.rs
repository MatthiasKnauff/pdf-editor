//! Kennwortschutz (AES-256, PDF 2.0) über lopdf

use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use lopdf::{Document, EncryptionState, EncryptionVersion, LoadOptions, Permissions};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::Arc;

#[derive(Deserialize, Clone, Debug)]
pub struct Protection {
    /// Kennwort zum Öffnen (leer = ohne Kennwort öffnen, nur Rechte einschränken)
    pub user: String,
    /// Kennwort für Rechte-Änderungen (leer = wie Öffnen-Kennwort)
    pub owner: String,
    pub print: bool,
    pub copy: bool,
    pub edit: bool,
}

pub fn protect(bytes: &[u8], p: &Protection) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_mem(bytes).map_err(|e| format!("PDF für den Schutz nicht lesbar: {e}"))?;
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| e.to_string())?;
    // für Barrierefreiheit immer erlaubt
    let mut perms = Permissions::COPYABLE_FOR_ACCESSIBILITY;
    if p.print {
        perms |= Permissions::PRINTABLE | Permissions::PRINTABLE_IN_HIGH_QUALITY;
    }
    if p.copy {
        perms |= Permissions::COPYABLE;
    }
    if p.edit {
        perms |= Permissions::MODIFIABLE | Permissions::ANNOTABLE | Permissions::FILLABLE | Permissions::ASSEMBLABLE;
    }
    let owner = if p.owner.is_empty() {
        if p.user.is_empty() {
            // ohne Kennwörter: zufälliges Rechte-Kennwort, damit die Einschränkungen gelten
            let mut r = [0u8; 16];
            getrandom::fill(&mut r).map_err(|e| e.to_string())?;
            r.iter().map(|b| format!("{b:02x}")).collect()
        } else {
            p.user.clone()
        }
    } else {
        p.owner.clone()
    };
    let filter: Arc<dyn CryptFilter> = Arc::new(Aes256CryptFilter);
    let state = EncryptionState::try_from(EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), filter)]),
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: &owner,
        user_password: &p.user,
        permissions: perms,
    })
    .map_err(|e| format!("Schutz konnte nicht eingerichtet werden: {e}"))?;
    doc.version = "2.0".into();
    doc.encrypt(&state).map_err(|e| format!("Verschlüsseln fehlgeschlagen: {e}"))?;
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
    Ok(out)
}

/// Schutz entfernen (zum Bearbeiten eines mit Kennwort geöffneten Dokuments).
/// Schreibt eine vollständig unverschlüsselte Datei ohne Verweise auf die alte Verschlüsselung.
pub fn unprotect(bytes: &[u8], password: &str) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_mem_with_options(bytes, LoadOptions::with_password(password)).map_err(|e| format!("Entschlüsseln fehlgeschlagen: {e}"))?;
    if doc.is_encrypted() {
        doc.decrypt(password).map_err(|e| format!("Entschlüsseln fehlgeschlagen: {e}"))?;
    }
    if let Ok(r) = doc.trailer.get(b"Encrypt").and_then(|o| o.as_reference()) {
        doc.objects.remove(&r);
    }
    doc.trailer.remove(b"Encrypt");
    doc.encryption_state = None;
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
    Ok(out)
}
