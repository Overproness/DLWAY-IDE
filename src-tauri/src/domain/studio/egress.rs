//! Network access for the Studio without CORS and without secrets in the WebView (docs/mvs/03-native-seams.md N-3).
//!
//! The WebView says what to fetch and *which* secret to attach (`secret_headers`); Rust adds the secret
//! from the keychain, so the value never travels through the page. Where a request may go is decided
//! here: a short list of services the Studio uses, loopback servers when the caller says it is talking
//! to a local server (Ollama, Jupyter), and any public web page when the caller asks for it, after the
//! address it resolves to is checked (no private, loopback or link-local ranges).

use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use futures::StreamExt;
use sha2::{Digest, Sha256};
use url::Url;

use super::secrets::Secrets;

/// Services the Studio talks to. A leading `*.` matches any subdomain.
const BUILT_IN_HOSTS: &[&str] = &[
    "www.kaggle.com",
    "kaggle.com",
    "huggingface.co",
    "*.huggingface.co",
    "*.hf.co",
    "export.arxiv.org",
    "arxiv.org",
    "pypi.org",
    "api.github.com",
];

const MAX_REDIRECTS: usize = 5;
const DEFAULT_MAX_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Debug, Clone, Default)]
pub struct Request {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
    /// Header name → `bearer:<secret>`, `basic:<secret>` (a JSON `{username,key}` or `user:password`) or `raw:<secret>`.
    pub secret_headers: Vec<(String, String)>,
    /// The caller is talking to a server on this machine (a local model server, Jupyter).
    pub local: bool,
    /// Any public web page, after the address check. For "fetch this URL" tools.
    pub public_web: bool,
    pub max_bytes: Option<u64>,
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct Head {
    pub status: u16,
    pub status_text: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Downloaded {
    pub sha256: String,
    pub size: u64,
}

pub struct Egress {
    secrets: Arc<Secrets>,
    extra_hosts: Mutex<Vec<String>>,
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_documentation()
                || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64.0.0/10, carrier-grade NAT
                || o[0] == 0
                || o[0] >= 240)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(v4));
            }
            let s = v6.segments();
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local fc00::/7
                || (s[0] & 0xffc0) == 0xfe80) // link local fe80::/10
        }
    }
}

fn is_loopback_host(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host.eq_ignore_ascii_case("localhost")
        || host.parse::<IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
}

fn host_matches(pattern: &str, host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    match pattern.strip_prefix("*.") {
        Some(suffix) => host.ends_with(&format!(".{suffix}")),
        None => host == pattern,
    }
}

fn secret_value(secrets: &Secrets, spec: &str) -> Result<String, String> {
    let (kind, name) = spec.split_once(':').ok_or_else(|| "A secret header must be written kind:name.".to_string())?;
    let secret = secrets.get(name)?.ok_or_else(|| "The secret for this request has not been saved yet. Add it in Settings.".to_string())?;
    match kind {
        "bearer" => Ok(format!("Bearer {secret}")),
        "raw" => Ok(secret),
        "basic" => {
            let pair = match serde_json::from_str::<serde_json::Value>(&secret) {
                Ok(json) => {
                    let user = json.get("username").and_then(|v| v.as_str()).unwrap_or_default();
                    let key = json.get("key").or_else(|| json.get("password")).and_then(|v| v.as_str()).unwrap_or_default();
                    format!("{user}:{key}")
                }
                Err(_) => secret,
            };
            Ok(format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(pair)))
        }
        _ => Err("A secret header kind must be bearer, basic or raw.".to_string()),
    }
}

impl Egress {
    pub fn new(secrets: Arc<Secrets>) -> Self {
        Egress { secrets, extra_hosts: Mutex::new(Vec::new()) }
    }

    /// Adds a host the person configured (for example the base URL of their AI provider).
    pub fn allow_host(&self, host: &str) {
        let host = host.trim().to_ascii_lowercase();
        let mut extras = self.extra_hosts.lock().unwrap();
        if !host.is_empty() && !extras.contains(&host) {
            extras.push(host);
        }
    }

    /// Whether a request may go to `url`, and the addresses to connect to when they were checked here.
    async fn authorise(&self, url: &Url, request: &Request) -> Result<Option<Vec<SocketAddr>>, String> {
        if !matches!(url.scheme(), "http" | "https") {
            return Err("Only web addresses (http and https) can be fetched.".to_string());
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err("An address cannot carry a user name or password.".to_string());
        }
        let host = url.host_str().ok_or_else(|| "That address has no host.".to_string())?.to_ascii_lowercase();
        let port = url.port_or_known_default().unwrap_or(443);
        if BUILT_IN_HOSTS.iter().any(|p| host_matches(p, &host)) {
            if url.scheme() != "https" {
                return Err(format!("{host} must be reached over https."));
            }
            return Ok(None);
        }
        if self.extra_hosts.lock().unwrap().iter().any(|h| *h == host || *h == format!("{host}:{port}")) {
            return Ok(None);
        }
        if is_loopback_host(&host) {
            return if request.local { Ok(None) } else { Err("DLWAY does not connect to this computer from here.".to_string()) };
        }
        if request.public_web {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port)).await.map_err(|_| format!("{host} could not be found."))?.collect();
            if addrs.is_empty() || addrs.iter().any(|a| !is_public_ip(a.ip())) {
                return Err(format!("{host} points at a private or local address, so DLWAY will not fetch it."));
            }
            return Ok(Some(addrs));
        }
        Err(format!("DLWAY does not connect to {host} from the Studio."))
    }

    fn client(&self, request: &Request, url: &Url, pinned: &Option<Vec<SocketAddr>>) -> Result<reqwest::Client, String> {
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(request.timeout_secs.unwrap_or(120)))
            .connect_timeout(Duration::from_secs(20))
            .user_agent("DLWAY");
        if let (Some(addrs), Some(host)) = (pinned, url.host_str()) {
            builder = builder.resolve(host, addrs[0]);
        }
        builder.build().map_err(|e| format!("The network client could not start: {e}"))
    }

    async fn send_following(&self, request: &Request) -> Result<(reqwest::Response, Url), String> {
        let first = Url::parse(&request.url).map_err(|_| "That is not a valid address.".to_string())?;
        let first_host = first.host_str().map(|h| h.to_ascii_lowercase());
        let mut url = first;
        let mut method = request.method.to_ascii_uppercase();
        let mut body = request.body.clone();
        for _ in 0..=MAX_REDIRECTS {
            let pinned = self.authorise(&url, request).await?;
            let client = self.client(request, &url, &pinned)?;
            let verb = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "That is not an HTTP method.".to_string())?;
            let mut builder = client.request(verb, url.clone());
            let same_host = url.host_str().map(|h| h.to_ascii_lowercase()) == first_host;
            for (name, value) in &request.headers {
                if !same_host && name.eq_ignore_ascii_case("authorization") {
                    continue;
                }
                builder = builder.header(name.as_str(), value.as_str());
            }
            if same_host {
                for (name, spec) in &request.secret_headers {
                    builder = builder.header(name.as_str(), secret_value(&self.secrets, spec)?);
                }
            }
            if let Some(bytes) = &body {
                builder = builder.body(bytes.clone());
            }
            let response = builder.send().await.map_err(|e| describe_error(&e.without_url().to_string(), &url))?;
            let status = response.status();
            if status.is_redirection() && status.as_u16() != 304 {
                let Some(location) = response.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()) else {
                    return Ok((response, url));
                };
                url = url.join(location).map_err(|_| "The server sent a redirect to an invalid address.".to_string())?;
                if matches!(status.as_u16(), 301 | 302 | 303) && method != "GET" && method != "HEAD" {
                    method = "GET".to_string();
                    body = None;
                }
                continue;
            }
            return Ok((response, url));
        }
        Err("The server redirected too many times.".to_string())
    }

    /// Sends the request and hands the answer's head, then each chunk of its body, to the callbacks.
    /// `on_chunk` returns `false` to stop reading (the caller cancelled).
    pub async fn fetch(&self, request: &Request, on_head: impl FnOnce(&Head), mut on_chunk: impl FnMut(&[u8]) -> bool) -> Result<(), String> {
        let (response, url) = self.send_following(request).await?;
        let head = head_of(&response, &url);
        let limit = request.max_bytes.unwrap_or(DEFAULT_MAX_BYTES);
        on_head(&head);
        let mut total = 0u64;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| describe_error(&e.without_url().to_string(), &url))?;
            total += chunk.len() as u64;
            if total > limit {
                return Err(format!("The answer is larger than the {} MB limit.", limit / 1024 / 1024));
            }
            if !on_chunk(&chunk) {
                break;
            }
        }
        Ok(())
    }

    /// The whole answer in memory, capped by `max_bytes`.
    pub async fn fetch_all(&self, request: &Request) -> Result<(Head, Vec<u8>), String> {
        let mut head = None;
        let mut body = Vec::new();
        self.fetch(request, |h| head = Some(h.clone()), |chunk| {
            body.extend_from_slice(chunk);
            true
        })
        .await?;
        Ok((head.ok_or_else(|| "No answer arrived.".to_string())?, body))
    }

    /// Downloads to `dest` through `<dest>.part`, resuming a cut download when the server supports ranges.
    pub async fn download(&self, request: &Request, dest: &Path, resume: bool, mut on_progress: impl FnMut(u64, Option<u64>), cancel: &AtomicBool) -> Result<Downloaded, String> {
        use std::io::{Read, Write};
        let part = {
            let mut name = dest.file_name().map(|n| n.to_os_string()).unwrap_or_default();
            name.push(".part");
            dest.with_file_name(name)
        };
        let existing = if resume { std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0) } else { 0 };
        let mut request = request.clone();
        if existing > 0 {
            request.headers.retain(|(n, _)| !n.eq_ignore_ascii_case("range"));
            request.headers.push(("Range".to_string(), format!("bytes={existing}-")));
        }
        request.max_bytes = Some(u64::MAX);
        request.timeout_secs = Some(request.timeout_secs.unwrap_or(24 * 3600));
        let (response, url) = self.send_following(&request).await?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!("The server answered {} {}.", status.as_u16(), status.canonical_reason().unwrap_or("")).trim().to_string());
        }
        let resumed = existing > 0 && status.as_u16() == 206;
        let mut hasher = Sha256::new();
        let mut file = if resumed {
            let mut old = std::fs::File::open(&part).map_err(|e| format!("The partial download could not be read: {e}"))?;
            let mut buffer = vec![0u8; 1 << 20];
            loop {
                let n = old.read(&mut buffer).map_err(|e| format!("The partial download could not be read: {e}"))?;
                if n == 0 {
                    break;
                }
                hasher.update(&buffer[..n]);
            }
            std::fs::OpenOptions::new().append(true).open(&part).map_err(|e| format!("The download could not continue: {e}"))?
        } else {
            std::fs::File::create(&part).map_err(|e| format!("The download could not start: {e}"))?
        };
        let mut done = if resumed { existing } else { 0 };
        let total = response.content_length().map(|n| n + if resumed { existing } else { 0 });
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            if cancel.load(Ordering::Relaxed) {
                return Err("The download was cancelled.".to_string());
            }
            let chunk = chunk.map_err(|e| describe_error(&e.without_url().to_string(), &url))?;
            file.write_all(&chunk).map_err(|e| format!("The file could not be written: {e}"))?;
            hasher.update(&chunk);
            done += chunk.len() as u64;
            on_progress(done, total);
        }
        file.flush().map_err(|e| format!("The file could not be written: {e}"))?;
        drop(file);
        std::fs::rename(&part, dest).map_err(|e| format!("The finished download could not be saved: {e}"))?;
        Ok(Downloaded { sha256: hex(&hasher.finalize()), size: done })
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn head_of(response: &reqwest::Response, url: &Url) -> Head {
    Head {
        status: response.status().as_u16(),
        status_text: response.status().canonical_reason().unwrap_or("").to_string(),
        url: url.to_string(),
        headers: response.headers().iter().filter_map(|(k, v)| v.to_str().ok().map(|v| (k.as_str().to_string(), v.to_string()))).collect(),
    }
}

fn describe_error(message: &str, url: &Url) -> String {
    let host = url.host_str().unwrap_or("the server");
    let lower = message.to_ascii_lowercase();
    if lower.contains("timed out") || lower.contains("timeout") {
        format!("{host} did not answer in time.")
    } else if lower.contains("dns") || lower.contains("resolve") || lower.contains("no such host") || lower.contains("name or service") {
        format!("{host} could not be found. Check the internet connection.")
    } else if lower.contains("connect") {
        format!("DLWAY could not connect to {host}.")
    } else {
        format!("The request to {host} failed: {message}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::studio::secrets::MemoryStore;
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::{IntoResponse, Redirect, Response};
    use axum::routing::get;
    use axum::Router;

    async fn serve(router: Router) -> SocketAddr {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        addr
    }

    fn egress_with(secrets: &[(&str, &str)]) -> Egress {
        let store = Secrets::new(Box::new(MemoryStore::default()));
        for (name, value) in secrets {
            store.set(name, value).unwrap();
        }
        Egress::new(Arc::new(store))
    }

    fn local(url: String) -> Request {
        Request { method: "GET".into(), url, local: true, ..Default::default() }
    }

    #[test]
    fn classifies_addresses() {
        for private in ["10.0.0.1", "192.168.1.5", "172.16.0.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:10.0.0.1"] {
            assert!(!is_public_ip(private.parse().unwrap()), "{private} should not be public");
        }
        for public in ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"] {
            assert!(is_public_ip(public.parse().unwrap()), "{public} should be public");
        }
    }

    #[test]
    fn host_patterns() {
        assert!(host_matches("*.huggingface.co", "datasets-server.huggingface.co"));
        assert!(!host_matches("*.huggingface.co", "huggingface.co"));
        assert!(!host_matches("*.huggingface.co", "evilhuggingface.co"));
        assert!(host_matches("www.kaggle.com", "WWW.KAGGLE.COM"));
    }

    #[tokio::test]
    async fn refuses_hosts_that_are_not_allowed() {
        let egress = egress_with(&[]);
        let denied = egress.fetch_all(&Request { method: "GET".into(), url: "https://example.com/".into(), ..Default::default() }).await.unwrap_err();
        assert!(denied.contains("does not connect to example.com"), "{denied}");
        let local_denied = egress.fetch_all(&Request { method: "GET".into(), url: "http://127.0.0.1:9/".into(), ..Default::default() }).await.unwrap_err();
        assert!(local_denied.contains("this computer"), "{local_denied}");
        let http_denied = egress.fetch_all(&Request { method: "GET".into(), url: "http://www.kaggle.com/".into(), ..Default::default() }).await.unwrap_err();
        assert!(http_denied.contains("https"), "{http_denied}");
        let userinfo = egress.fetch_all(&Request { method: "GET".into(), url: "https://user:pw@www.kaggle.com/".into(), ..Default::default() }).await.unwrap_err();
        assert!(userinfo.contains("user name"), "{userinfo}");
    }

    #[tokio::test]
    async fn public_web_refuses_private_addresses_after_lookup() {
        let egress = egress_with(&[]);
        let denied = egress.fetch_all(&Request { method: "GET".into(), url: "http://127.0.0.1:9/".into(), public_web: true, ..Default::default() }).await.unwrap_err();
        assert!(denied.contains("this computer"), "loopback is only for local servers: {denied}");
        let denied = egress.fetch_all(&Request { method: "GET".into(), url: "http://192.168.0.10/".into(), public_web: true, ..Default::default() }).await.unwrap_err();
        assert!(denied.contains("private or local"), "{denied}");
        let denied = egress.fetch_all(&Request { method: "GET".into(), url: "http://169.254.169.254/latest/meta-data".into(), public_web: true, ..Default::default() }).await.unwrap_err();
        assert!(denied.contains("private or local"), "{denied}");
    }

    #[tokio::test]
    async fn fetches_from_a_local_server_with_headers_and_a_body() {
        async fn echo(headers: HeaderMap, body: String) -> String {
            format!("{}|{}", headers.get("x-test").and_then(|v| v.to_str().ok()).unwrap_or(""), body)
        }
        let addr = serve(Router::new().route("/echo", axum::routing::post(echo))).await;
        let egress = egress_with(&[]);
        let request = Request { method: "POST".into(), url: format!("http://{addr}/echo"), headers: vec![("x-test".into(), "yes".into())], body: Some(b"hello".to_vec()), local: true, ..Default::default() };
        let (head, body) = egress.fetch_all(&request).await.unwrap();
        assert_eq!(head.status, 200);
        assert_eq!(String::from_utf8(body).unwrap(), "yes|hello");
    }

    #[tokio::test]
    async fn adds_secrets_from_the_keychain_and_never_shows_them() {
        async fn auth(headers: HeaderMap) -> String {
            headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("none").to_string()
        }
        let addr = serve(Router::new().route("/auth", get(auth))).await;
        let egress = egress_with(&[("dlway.studio.kaggle", r#"{"username":"ada","key":"s3cret"}"#), ("dlway.studio.hf", "hf_token")]);
        let mut request = local(format!("http://{addr}/auth"));
        request.secret_headers = vec![("Authorization".into(), "basic:dlway.studio.kaggle".into())];
        let (_, body) = egress.fetch_all(&request).await.unwrap();
        assert_eq!(String::from_utf8(body).unwrap(), format!("Basic {}", base64::engine::general_purpose::STANDARD.encode("ada:s3cret")));
        request.secret_headers = vec![("Authorization".into(), "bearer:dlway.studio.hf".into())];
        let (_, body) = egress.fetch_all(&request).await.unwrap();
        assert_eq!(String::from_utf8(body).unwrap(), "Bearer hf_token");
        request.secret_headers = vec![("Authorization".into(), "bearer:dlway.studio.missing".into())];
        let missing = egress.fetch_all(&request).await.unwrap_err();
        assert!(missing.contains("has not been saved"), "{missing}");
        assert!(!missing.contains("hf_token"));
    }

    #[tokio::test]
    async fn a_redirect_to_a_denied_host_is_stopped_and_secrets_stay_on_their_host() {
        async fn to_denied() -> Redirect {
            Redirect::temporary("https://example.com/steal")
        }
        let addr = serve(Router::new().route("/out", get(to_denied))).await;
        let egress = egress_with(&[("dlway.studio.hf", "hf_token")]);
        let mut request = local(format!("http://{addr}/out"));
        request.secret_headers = vec![("Authorization".into(), "bearer:dlway.studio.hf".into())];
        let denied = egress.fetch_all(&request).await.unwrap_err();
        assert!(denied.contains("does not connect to example.com"), "{denied}");
    }

    #[tokio::test]
    async fn follows_redirects_on_the_same_host_and_caps_the_answer() {
        async fn start() -> Redirect {
            Redirect::temporary("/final")
        }
        async fn end() -> &'static str {
            "0123456789"
        }
        let addr = serve(Router::new().route("/start", get(start)).route("/final", get(end))).await;
        let egress = egress_with(&[]);
        let (head, body) = egress.fetch_all(&local(format!("http://{addr}/start"))).await.unwrap();
        assert_eq!(head.status, 200);
        assert_eq!(body, b"0123456789");
        let mut capped = local(format!("http://{addr}/final"));
        capped.max_bytes = Some(4);
        assert!(egress.fetch_all(&capped).await.unwrap_err().contains("larger than"));
    }

    #[tokio::test]
    async fn streams_chunks_and_can_be_stopped() {
        let addr = serve(Router::new().route("/big", get(|| async { "x".repeat(200_000) }))).await;
        let egress = egress_with(&[]);
        let mut seen = 0usize;
        egress
            .fetch(&local(format!("http://{addr}/big")), |_| {}, |chunk| {
                seen += chunk.len();
                false
            })
            .await
            .unwrap();
        assert!(seen > 0 && seen < 200_000, "stopped after the first chunk, saw {seen}");
    }

    #[tokio::test]
    async fn downloads_and_resumes_a_cut_download() {
        const DATA: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
        async fn file(headers: HeaderMap) -> Response {
            if let Some(range) = headers.get("range").and_then(|v| v.to_str().ok()) {
                let start: usize = range.trim_start_matches("bytes=").trim_end_matches('-').parse().unwrap();
                return (StatusCode::PARTIAL_CONTENT, DATA[start..].to_vec()).into_response();
            }
            DATA.to_vec().into_response()
        }
        let addr = serve(Router::new().route("/file", get(file))).await;
        let egress = egress_with(&[]);
        let dir = std::env::temp_dir().join(format!("dlway-egress-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("out.bin");
        std::fs::write(dir.join("out.bin.part"), &DATA[..10]).unwrap();
        let cancel = AtomicBool::new(false);
        let mut last = (0, None);
        let done = egress.download(&local(format!("http://{addr}/file")), &dest, true, |d, t| last = (d, t), &cancel).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), DATA);
        assert_eq!(done.size, DATA.len() as u64);
        assert_eq!(done.sha256, hex(&Sha256::digest(DATA)));
        assert_eq!(last.0, DATA.len() as u64);
        assert!(!dir.join("out.bin.part").exists());
        // Without resume the old part is ignored.
        std::fs::remove_file(&dest).unwrap();
        std::fs::write(dir.join("out.bin.part"), b"garbage").unwrap();
        egress.download(&local(format!("http://{addr}/file")), &dest, false, |_, _| {}, &cancel).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), DATA);
    }

    #[tokio::test]
    async fn a_cancelled_download_keeps_the_part_for_later() {
        let addr = serve(Router::new().route("/file", get(|| async { "y".repeat(100_000) }))).await;
        let egress = egress_with(&[]);
        let dir = std::env::temp_dir().join(format!("dlway-egress-cancel-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("out.bin");
        let cancel = AtomicBool::new(true);
        let error = egress.download(&local(format!("http://{addr}/file")), &dest, false, |_, _| {}, &cancel).await.unwrap_err();
        assert!(error.contains("cancelled"));
        assert!(!dest.exists());
    }
}
