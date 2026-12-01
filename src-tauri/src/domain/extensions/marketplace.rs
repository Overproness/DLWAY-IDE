use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::fs;
use std::io::{copy, Read, Seek};
use zip::ZipArchive;
use anyhow::{Result, anyhow};
use reqwest::Client;

// ─────────────────────────────────────────────────────────────────────────────
// Open VSX gallery with VS Code Marketplace-style protections:
//  * a blocklist of extensions Microsoft removed from its Marketplace as
//    malware / impersonation / spam (public list, refreshed every 6 hours);
//  * every download is checked against Open VSX's SHA-256 and, when the
//    version is signed, its Ed25519 signature (key served by open-vsx.org);
//  * publisher verification and other signals are passed to the UI, which
//    asks before installing anything that is not clearly trustworthy.
// ─────────────────────────────────────────────────────────────────────────────

const OPEN_VSX: &str = "https://open-vsx.org";
const REMOVED_PACKAGES_URL: &str =
    "https://raw.githubusercontent.com/microsoft/vsmarketplace/main/RemovedPackages.md";
const BLOCKLIST_TTL: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);

fn http_client() -> Client {
    Client::builder()
        .user_agent("DLWAY-IDE")
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap_or_else(|_| Client::new())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct MarketplaceExtension {
    pub namespace: String,
    pub name: String,
    pub version: String,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
    pub description: Option<String>,
    #[serde(rename = "iconUrl")]
    pub icon_url: Option<String>,
    #[serde(rename = "downloadCount")]
    pub download_count: Option<u64>,
    #[serde(rename = "averageRating")]
    pub average_rating: Option<f64>,
    /// The namespace owner proved ownership on Open VSX.
    #[serde(default)]
    pub verified: Option<bool>,
    #[serde(default)]
    pub deprecated: Option<bool>,
    #[serde(default)]
    pub timestamp: Option<String>,
    /// Set when the extension is on the removed-packages blocklist ("Malware", "Impersonation"…).
    #[serde(default)]
    pub blocked: Option<String>,
}

// ── Blocklist ────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Clone)]
pub struct BlockedExtension {
    pub id: String,
    /// "Malware", "Impersonation", "Untrustworthy", "Spam"…
    pub kind: String,
    pub date: String,
}

lazy_static::lazy_static! {
    static ref BLOCKLIST: std::sync::Mutex<Option<(std::time::Instant, std::sync::Arc<Vec<BlockedExtension>>)>> =
        std::sync::Mutex::new(None);
}

/// Parse the markdown table `| Extension Identifier | Removal Date | Type |`.
pub fn parse_removed_packages(markdown: &str) -> Vec<BlockedExtension> {
    let mut out = Vec::new();
    for line in markdown.lines() {
        let line = line.trim();
        if !line.starts_with('|') {
            continue;
        }
        let cells: Vec<&str> = line.trim_matches('|').split('|').map(|c| c.trim()).collect();
        if cells.len() < 3 || cells[0].is_empty() || cells[0].starts_with("---") || cells[0].eq_ignore_ascii_case("Extension Identifier") {
            continue;
        }
        if !cells[0].contains('.') {
            continue;
        }
        out.push(BlockedExtension {
            id: cells[0].to_lowercase(),
            date: cells[1].to_string(),
            kind: cells[2].to_string(),
        });
    }
    out
}

/// The blocklist (cached). Offline: the last copy fetched, or empty.
pub async fn blocklist() -> std::sync::Arc<Vec<BlockedExtension>> {
    if let Ok(guard) = BLOCKLIST.lock() {
        if let Some((at, list)) = guard.as_ref() {
            if at.elapsed() < BLOCKLIST_TTL {
                return list.clone();
            }
        }
    }
    let fetched = async {
        let response = http_client()
            .get(REMOVED_PACKAGES_URL)
            .timeout(std::time::Duration::from_secs(15))
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        Some(parse_removed_packages(&response.text().await.ok()?))
    }
    .await;
    let mut guard = match BLOCKLIST.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    match fetched {
        Some(list) if !list.is_empty() => {
            let list = std::sync::Arc::new(list);
            *guard = Some((std::time::Instant::now(), list.clone()));
            list
        }
        _ => guard.as_ref().map(|(_, l)| l.clone()).unwrap_or_default(),
    }
}

pub async fn blocked_reason(publisher: &str, name: &str) -> Option<BlockedExtension> {
    let id = format!("{}.{}", publisher, name).to_lowercase();
    blocklist().await.iter().find(|b| b.id == id).cloned()
}

async fn mark_blocked(mut list: Vec<MarketplaceExtension>) -> Vec<MarketplaceExtension> {
    let blocked = blocklist().await;
    for ext in list.iter_mut() {
        let id = format!("{}.{}", ext.namespace, ext.name).to_lowercase();
        ext.blocked = blocked.iter().find(|b| b.id == id).map(|b| b.kind.clone());
    }
    list
}

// ── Safety summary for the install prompt ───────────────────────────────────

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionSafety {
    pub id: String,
    pub version: String,
    pub display_name: Option<String>,
    pub verified: bool,
    /// Published by an account that is not a member of the namespace.
    pub unrelated_publisher: bool,
    pub deprecated: bool,
    pub download_count: u64,
    pub average_rating: Option<f64>,
    pub review_count: u64,
    pub published_at: Option<String>,
    pub repository: Option<String>,
    pub license: Option<String>,
    pub publisher_login: Option<String>,
    /// Open VSX signed this version; install verifies the signature.
    pub signed: bool,
    /// Open VSX publishes a SHA-256 for this version; install verifies it.
    pub has_checksum: bool,
    pub blocked: Option<BlockedExtension>,
}

async fn fetch_metadata(client: &Client, publisher: &str, name: &str, version: &str) -> Result<serde_json::Value> {
    let mut url = format!("{}/api/{}/{}", OPEN_VSX, urlencoding::encode(publisher), urlencoding::encode(name));
    if !version.is_empty() {
        url.push('/');
        url.push_str(&urlencoding::encode(version));
    }
    let response = client.get(&url).timeout(std::time::Duration::from_secs(15)).send().await?;
    if !response.status().is_success() {
        return Err(anyhow!("Open VSX has no {}.{} {}({})", publisher, name, if version.is_empty() { String::new() } else { format!("v{} ", version) }, response.status()));
    }
    Ok(response.json().await?)
}

pub async fn get_extension_safety(publisher: String, name: String, version: String) -> Result<ExtensionSafety> {
    let client = http_client();
    let meta = fetch_metadata(&client, &publisher, &name, &version).await?;
    let files = meta.get("files");
    let file = |key: &str| files.and_then(|f| f.get(key)).and_then(|v| v.as_str()).map(|s| s.to_string());
    let s = |key: &str| meta.get(key).and_then(|v| v.as_str()).map(|v| v.to_string());
    Ok(ExtensionSafety {
        id: format!("{}.{}", publisher, name),
        version: s("version").unwrap_or(version),
        display_name: s("displayName"),
        verified: meta.get("verified").and_then(|v| v.as_bool()).unwrap_or(false),
        unrelated_publisher: meta.get("unrelatedPublisher").and_then(|v| v.as_bool()).unwrap_or(false),
        deprecated: meta.get("deprecated").and_then(|v| v.as_bool()).unwrap_or(false),
        download_count: meta.get("downloadCount").and_then(|v| v.as_u64()).unwrap_or(0),
        average_rating: meta.get("averageRating").and_then(|v| v.as_f64()),
        review_count: meta.get("reviewCount").and_then(|v| v.as_u64()).unwrap_or(0),
        published_at: s("timestamp"),
        repository: s("repository"),
        license: s("license"),
        publisher_login: meta.get("publishedBy").and_then(|p| p.get("loginName")).and_then(|v| v.as_str()).map(|v| v.to_string()),
        signed: file("signature").is_some() && file("publicKey").is_some(),
        has_checksum: file("sha256").is_some(),
        blocked: blocked_reason(&publisher, &name).await,
    })
}

// ── Download verification ────────────────────────────────────────────────────

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{:02x}", b)).collect()
}

/// The 32-byte Ed25519 key inside a PEM "PUBLIC KEY" (SubjectPublicKeyInfo).
fn ed25519_key_from_pem(pem: &str) -> Result<Vec<u8>> {
    use base64::Engine;
    let body: String = pem.lines().filter(|l| !l.starts_with("-----")).map(|l| l.trim()).collect();
    let der = base64::engine::general_purpose::STANDARD.decode(body)?;
    const PREFIX: [u8; 12] = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];
    if der.len() != 44 || der[..12] != PREFIX {
        return Err(anyhow!("Open VSX signing key is not an Ed25519 key"));
    }
    Ok(der[12..].to_vec())
}

/// Check an Open VSX `.sigzip` (Ed25519 signature over the .vsix bytes).
pub fn verify_signature(vsix: &[u8], sigzip: &[u8], public_key_pem: &str) -> Result<()> {
    let mut archive = ZipArchive::new(std::io::Cursor::new(sigzip))?;
    let mut sig = Vec::new();
    archive
        .by_name(".signature.sig")
        .map_err(|_| anyhow!("signature file is missing .signature.sig"))?
        .read_to_end(&mut sig)?;
    let key = ed25519_key_from_pem(public_key_pem)?;
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, key)
        .verify(vsix, &sig)
        .map_err(|_| anyhow!("signature does not match the downloaded file"))
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InstallVerification {
    pub sha256: String,
    pub checksum_verified: bool,
    pub signature_verified: bool,
}

async fn fetch_bytes(client: &Client, url: &str) -> Result<bytes::Bytes> {
    let response = client.get(url).send().await?;
    if !response.status().is_success() {
        return Err(anyhow!("download failed ({}) for {}", response.status(), url));
    }
    Ok(response.bytes().await?)
}

/// Download a version from Open VSX and refuse it unless it passes the checks.
async fn download_verified(client: &Client, publisher: &str, name: &str, version: &str) -> Result<(bytes::Bytes, InstallVerification)> {
    if let Some(blocked) = blocked_reason(publisher, name).await {
        return Err(anyhow!(
            "{}.{} is blocked: removed from the VS Code Marketplace as {} on {}",
            publisher, name, blocked.kind, blocked.date
        ));
    }
    let meta = fetch_metadata(client, publisher, name, version).await?;
    let file = |key: &str| meta.get("files").and_then(|f| f.get(key)).and_then(|v| v.as_str()).map(|s| s.to_string());
    let download = file("download").unwrap_or_else(|| {
        format!("{}/api/{}/{}/{}/file/{}.{}-{}.vsix", OPEN_VSX, publisher, name, version, publisher, name, version)
    });
    let vsix = fetch_bytes(client, &download).await?;
    let sha256 = sha256_hex(&vsix);

    let mut checksum_verified = false;
    if let Some(url) = file("sha256") {
        let expected = String::from_utf8_lossy(&fetch_bytes(client, &url).await?).trim().to_lowercase();
        let expected = expected.split_whitespace().next().unwrap_or("").to_string();
        if expected != sha256 {
            return Err(anyhow!(
                "{}.{} failed its checksum (expected {}, got {}) — not installed",
                publisher, name, expected, sha256
            ));
        }
        checksum_verified = true;
    }

    let mut signature_verified = false;
    if let (Some(sig_url), Some(key_url)) = (file("signature"), file("publicKey")) {
        let sigzip = fetch_bytes(client, &sig_url).await?;
        let pem = String::from_utf8_lossy(&fetch_bytes(client, &key_url).await?).to_string();
        verify_signature(&vsix, &sigzip, &pem)
            .map_err(|e| anyhow!("{}.{} failed its signature check: {} — not installed", publisher, name, e))?;
        signature_verified = true;
    }

    if !checksum_verified && !signature_verified {
        return Err(anyhow!(
            "Open VSX has no checksum or signature for {}.{} {} — not installed. If you trust it, install its .vsix file yourself.",
            publisher, name, version
        ));
    }
    Ok((vsix, InstallVerification { sha256, checksum_verified, signature_verified }))
}

/// Search Open VSX. Understands VS Code's filters: `@category:themes`
/// (or `@category:"programming languages"`), `@popular` / `@sort:installs`.
pub async fn search_extensions(query: String) -> Result<Vec<MarketplaceExtension>> {
    let client = http_client();
    let (text, category, by_downloads) = parse_search_query(&query);
    let mut url = format!("{}/api/-/search?size=30", OPEN_VSX);
    if !text.is_empty() {
        url.push_str(&format!("&query={}", urlencoding::encode(&text)));
    }
    if let Some(category) = category {
        url.push_str(&format!("&category={}", urlencoding::encode(&category)));
    }
    if by_downloads || text.is_empty() {
        url.push_str("&sortBy=downloadCount&sortOrder=desc");
    }
    Ok(mark_blocked(fetch_extensions_from_url(client, url).await?).await)
}

/// (free text, Open VSX category, sort by downloads)
pub fn parse_search_query(query: &str) -> (String, Option<String>, bool) {
    let mut text = Vec::new();
    let mut category = None;
    let mut by_downloads = false;
    let mut rest = query.trim();
    while !rest.is_empty() {
        let lower = rest.to_lowercase();
        if lower.starts_with("@category:") {
            let value = &rest["@category:".len()..];
            let (cat, after) = if let Some(stripped) = value.strip_prefix('"') {
                match stripped.find('"') {
                    Some(end) => (&stripped[..end], &stripped[end + 1..]),
                    None => (stripped, ""),
                }
            } else {
                match value.find(char::is_whitespace) {
                    Some(end) => (&value[..end], &value[end..]),
                    None => (value, ""),
                }
            };
            // Open VSX category names are title case ("Themes", "Programming Languages").
            let titled = cat
                .split_whitespace()
                .map(|w| {
                    let mut c = w.chars();
                    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
                })
                .collect::<Vec<_>>()
                .join(" ");
            if !titled.is_empty() {
                category = Some(titled);
            }
            rest = after.trim_start();
            continue;
        }
        let (word, after) = match rest.find(char::is_whitespace) {
            Some(end) => (&rest[..end], &rest[end..]),
            None => (rest, ""),
        };
        match word.to_lowercase().as_str() {
            "@popular" | "@sort:installs" | "@recommended" => by_downloads = true,
            _ => text.push(word),
        }
        rest = after.trim_start();
    }
    (text.join(" "), category, by_downloads)
}

pub async fn get_popular_extensions() -> Result<Vec<MarketplaceExtension>> {
    let client = http_client();
    let url = format!("{}/api/-/search?size=30&sortBy=downloadCount&sortOrder=desc", OPEN_VSX);
    Ok(mark_blocked(fetch_extensions_from_url(client, url).await?).await)
}

async fn fetch_extensions_from_url(client: Client, url: String) -> Result<Vec<MarketplaceExtension>> {
    // Hardened error states (Milestone E): timeouts and HTTP errors return
    // actionable messages instead of bubbling raw reqwest debug output.
    let response = client
        .get(&url)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                anyhow::anyhow!("Open VSX timed out — check your connection and retry")
            } else if e.is_connect() {
                anyhow::anyhow!("Cannot reach open-vsx.org — offline? Extensions still work; only the gallery is unavailable")
            } else {
                anyhow::anyhow!("Open VSX request failed: {e}")
            }
        })?;
    if !response.status().is_success() {
        let status = response.status();
        return Err(anyhow::anyhow!(
            "Open VSX returned {status}{}",
            if status.as_u16() == 429 { " — rate limited, wait a minute" } else { "" }
        ));
    }
    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|e| anyhow::anyhow!("Open VSX sent malformed JSON: {e}"))?;
    
    let mut results = Vec::new();
    if let Some(extensions) = data.get("extensions").and_then(|e| e.as_array()) {
        for ext in extensions {
            if let Ok(mut m) = serde_json::from_value::<MarketplaceExtension>(ext.clone()) {
                // Heuristic: if icon_url is missing, try to find it in files/icon or icons/small
                if m.icon_url.is_none() {
                    m.icon_url = ext.get("files").and_then(|f| f.get("icon")).and_then(|v| v.as_str()).map(|s| s.to_string())
                        .or_else(|| ext.get("icons").and_then(|i| i.get("small")).and_then(|v| v.as_str()).map(|s| s.to_string()));
                }
                results.push(m);
            }
        }
    }
    
    Ok(results)
}

pub async fn install_extension(
    publisher: String,
    name: String,
    version: String,
    extensions_dir: PathBuf
) -> Result<(String, InstallVerification)> {
    let client = http_client();
    let (bytes, verification) = download_verified(&client, &publisher, &name, &version).await?;
    let mut archive = ZipArchive::new(std::io::Cursor::new(bytes))?;

    let target_dir = extensions_dir.join(format!("{}.{}-{}", publisher, name, version));
    if !target_dir.exists() {
        fs::create_dir_all(&target_dir)?;
    }
    extract_vsix_entries(&mut archive, &target_dir)?;
    tracing::info!(
        "installed {}.{} {} (sha256 {}, checksum {}, signature {})",
        publisher, name, version, verification.sha256, verification.checksum_verified, verification.signature_verified
    );
    Ok((format!("{}.{}", publisher, name), verification))
}

fn extract_vsix_entries(archive: &mut ZipArchive<impl Read + Seek>, target_dir: &Path) -> Result<()> {
    for i in 0..archive.len() {
        let mut file = archive.by_index(i)?;
        let outpath = match file.enclosed_name() {
            Some(path) => {
                let path_str = path.to_string_lossy();
                if path_str.starts_with("extension/") {
                    target_dir.join(&path_str[10..])
                } else {
                    continue;
                }
            }
            None => continue,
        };

        if file.name().ends_with('/') {
            fs::create_dir_all(&outpath)?;
        } else {
            if let Some(p) = outpath.parent() {
                if !p.exists() {
                    fs::create_dir_all(p)?;
                }
            }
            let mut outfile = fs::File::create(&outpath)?;
            copy(&mut file, &mut outfile)?;
        }
    }
    Ok(())
}

/// (publisher, name) from a .vsix's extension/package.json.
pub fn vsix_identity(vsix_path: &Path) -> Option<(String, String)> {
    let mut archive = ZipArchive::new(fs::File::open(vsix_path).ok()?).ok()?;
    let mut entry = archive.by_name("extension/package.json").ok()?;
    let mut content = String::new();
    entry.read_to_string(&mut content).ok()?;
    let pkg: serde_json::Value = serde_json::from_str(&content).ok()?;
    Some((
        pkg.get("publisher")?.as_str()?.to_string(),
        pkg.get("name")?.as_str()?.to_string(),
    ))
}

/// Install a local `.vsix` file into the extensions directory.
pub fn install_vsix_from_path(vsix_path: &Path, extensions_dir: &Path) -> Result<(String, PathBuf)> {
    let file = fs::File::open(vsix_path)?;
    let mut archive = ZipArchive::new(file)?;

    let mut publisher = String::new();
    let mut name = String::new();
    let mut version = String::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.name() == "extension/package.json" {
            let mut content = String::new();
            entry.read_to_string(&mut content)?;
            let pkg: serde_json::Value = serde_json::from_str(&content)?;
            publisher = pkg
                .get("publisher")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();
            name = pkg
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("extension")
                .to_string();
            version = pkg
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("0.0.0")
                .to_string();
            break;
        }
    }

    if name.is_empty() {
        return Err(anyhow!("Invalid VSIX: missing extension/package.json"));
    }

    let target_dir = extensions_dir.join(format!("{}.{}-{}", publisher, name, version));
    if !target_dir.exists() {
        fs::create_dir_all(&target_dir)?;
    }

    let file = fs::File::open(vsix_path)?;
    let mut archive = ZipArchive::new(file)?;
    extract_vsix_entries(&mut archive, &target_dir)?;

    Ok((format!("{}.{}", publisher, name), target_dir))
}

pub async fn get_extension_details(publisher: String, name: String) -> Result<serde_json::Value> {
    let client = http_client();
    let url = format!("{}/api/{}/{}", OPEN_VSX, urlencoding::encode(&publisher), urlencoding::encode(&name));
    let response = client.get(url).send().await?;
    let mut data: serde_json::Value = response.json().await?;
    
    // Try to fetch README content if it exists in files
    if let Some(readme_url) = data.get("files").and_then(|f| f.get("readme")).and_then(|r| r.as_str()) {
        if let Ok(readme_response) = client.get(readme_url).send().await {
            if let Ok(readme_text) = readme_response.text().await {
                if let Some(obj) = data.as_object_mut() {
                    obj.insert("readme".to_string(), serde_json::Value::String(readme_text));
                }
            }
        }
    }
    
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_removed_packages_table() {
        let md = "# History\n\n| Extension Identifier | Removal Date | Type |\n|---|---|---|\n| ayushsshukla.lilim | 11/30/2026 | Untrustworthy |\n| datautility.data-utility-labs| 11/29/2026 | Malware |\n";
        let list = parse_removed_packages(md);
        assert_eq!(list.len(), 2);
        assert_eq!(list[1].id, "datautility.data-utility-labs");
        assert_eq!(list[1].kind, "Malware");
    }

    #[test]
    fn understands_vs_code_search_filters() {
        assert_eq!(parse_search_query("@category:themes"), (String::new(), Some("Themes".into()), false));
        assert_eq!(
            parse_search_query("python @category:\"programming languages\" @popular"),
            ("python".into(), Some("Programming Languages".into()), true)
        );
        assert_eq!(parse_search_query("prettier"), ("prettier".into(), None, false));
    }

    #[test]
    fn rejects_a_non_ed25519_key() {
        assert!(ed25519_key_from_pem("-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----").is_err());
    }
}
