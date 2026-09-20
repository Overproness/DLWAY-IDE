//! SAST + config-file rule engine. Most rules run through the generic,
//! data-driven table in `owasp_rules_data.rs` (regex over full file text —
//! not a real per-language AST; see that file's header for why). A handful
//! of checks need more than "does this pattern appear" — balanced-paren-free
//! "and NOT X elsewhere on the line", or "this pattern is ABSENT from the
//! whole file" — those live here as small dedicated functions instead of
//! being forced into the generic table.

use crate::domain::modules::owasp::MODULE_ID;
use crate::domain::modules::owasp_rules_data::SAST_RULES;
use crate::findings_store::Finding;
use std::sync::LazyLock;

fn line_number_at(content: &str, byte_offset: usize) -> i64 {
    1 + content.as_bytes()[..byte_offset.min(content.len())].iter().filter(|&&b| b == b'\n').count() as i64
}

fn line_text_at(content: &str, byte_offset: usize) -> String {
    let start = content[..byte_offset.min(content.len())].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let end = content[start..].find('\n').map(|i| start + i).unwrap_or(content.len());
    content[start..end].to_string()
}

fn make_finding(file: &str, line: i64, rule_id: &str, severity: &str, category: &str, cwe: &str, confidence: &str, title: impl Into<String>, help: impl Into<String>) -> Finding {
    Finding {
        id: String::new(),
        module: MODULE_ID.to_string(),
        rule_id: rule_id.to_string(),
        severity: severity.to_string(),
        title: title.into(),
        detail: help.into(),
        file: Some(file.to_string()),
        line: Some(line),
        evidence: Some(format!("{rule_id}@{line}")),
        status: String::new(),
        first_seen: String::new(),
        last_seen: String::new(),
        extra: serde_json::json!({ "owasp_category": category, "cwe": cwe, "confidence": confidence, "engine": "sast" }).to_string(),
    }
}

/// Runs every data-driven rule applicable to `ext` against `content`.
pub fn run_text_rules(file: &str, ext: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for rule in SAST_RULES {
        if !rule.extensions.contains(&ext) {
            continue;
        }
        let Ok(re) = regex::Regex::new(rule.pattern) else { continue };
        for mat in re.find_iter(content) {
            let line = line_number_at(content, mat.start());
            findings.push(make_finding(file, line, rule.id, rule.severity, rule.category, rule.cwe, rule.confidence, rule.message, rule.help));
        }
    }
    findings
}

// --- dedicated checks: config files ------------------------------------

static DOCKER_LATEST_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?m)^FROM\s+\S+:latest\b").unwrap());
static DOCKER_USER_ROOT_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?m)^USER\s+root\b").unwrap());
static DOCKER_USER_ANY_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?m)^USER\s+\S+").unwrap());

/// Dockerfile checks that need whole-file reasoning (absence of a `USER`
/// instruction defaults to root, which a single regex match can't express).
pub fn scan_dockerfile(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    if let Some(mat) = DOCKER_LATEST_RE.find(content) {
        let line = line_number_at(content, mat.start());
        findings.push(make_finding(file, line, "A05-dockerfile-latest-tag", "medium", "A05", "CWE-1104", "high", "Base image pinned to the :latest tag", "Pin a specific, immutable version tag so builds are reproducible and you control when the base image changes."));
    }
    if let Some(mat) = DOCKER_USER_ROOT_RE.find(content) {
        let line = line_number_at(content, mat.start());
        findings.push(make_finding(file, line, "A05-dockerfile-root-user", "medium", "A05", "CWE-250", "high", "Container explicitly runs as USER root", "Create and switch to an unprivileged user — running as root inside the container is unnecessary privilege."));
    } else if !DOCKER_USER_ANY_RE.is_match(content) {
        findings.push(make_finding(file, 1, "A05-dockerfile-root-user", "medium", "A05", "CWE-250", "medium", "Container has no USER instruction — defaults to root", "Add a USER instruction to run as an unprivileged user."));
    }
    findings
}

// --- dedicated checks: two-condition heuristics -------------------------

static PASSWORD_COMPARE_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)\bpassword\b\s*===?\s*[\w.]*[Pp]assword\b").unwrap());

/// Flags `password === user.password`-style plaintext comparisons — but not
/// when the same line already goes through bcrypt/compare/hash, which a
/// single regex can't express (no lookahead in the `regex` crate), so the
/// exclusion is a second, plain string check on the matched line.
pub fn scan_plaintext_password_compare(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for mat in PASSWORD_COMPARE_RE.find_iter(content) {
        let line_text = line_text_at(content, mat.start());
        let lower = line_text.to_ascii_lowercase();
        if lower.contains("bcrypt") || lower.contains("compare") || lower.contains("hash") {
            continue;
        }
        let line = line_number_at(content, mat.start());
        findings.push(make_finding(file, line, "A07-plaintext-password-compare", "high", "A07", "CWE-256", "medium", "Password compared directly instead of via a hashing library", "Never compare plaintext passwords — hash on signup and use a constant-time compare (e.g. bcrypt.compare()) on login."));
    }
    findings
}

static YAML_LOAD_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"yaml\.load\s*\(").unwrap());

/// `yaml.load()` without `Loader=yaml.SafeLoader` can construct arbitrary
/// Python objects from the input — flagged unless the same line already
/// specifies SafeLoader (again, a same-line exclusion check rather than a
/// lookahead, since the `regex` crate has none).
pub fn scan_yaml_unsafe_load(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for mat in YAML_LOAD_RE.find_iter(content) {
        let line_text = line_text_at(content, mat.start());
        if line_text.contains("SafeLoader") {
            continue;
        }
        let line = line_number_at(content, mat.start());
        findings.push(make_finding(file, line, "A08-insecure-deserialize-yaml", "high", "A08", "CWE-502", "high", "yaml.load() without SafeLoader can construct arbitrary Python objects", "Use yaml.safe_load() or yaml.load(stream, Loader=yaml.SafeLoader)."));
    }
    findings
}

static CI_USES_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"uses:\s*([\w.\-]+/[\w.\-]+)@([\w.\-]+)").unwrap());

fn is_full_sha(s: &str) -> bool {
    s.len() == 40 && s.chars().all(|c| c.is_ascii_hexdigit())
}

/// GitHub Actions steps pinned to a branch/tag (`@main`, `@v4`) instead of a
/// full commit SHA can silently change underneath you — flags any `uses:`
/// ref that isn't a 40-character hex SHA.
pub fn scan_unpinned_ci_actions(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for mat in CI_USES_RE.captures_iter(content) {
        let Some(whole) = mat.get(0) else { continue };
        let Some(ref_group) = mat.get(2) else { continue };
        if is_full_sha(ref_group.as_str()) {
            continue;
        }
        let line = line_number_at(content, whole.start());
        findings.push(make_finding(file, line, "A08-unpinned-ci-action", "low", "A08", "CWE-829", "medium", format!("GitHub Action pinned to a mutable ref (@{})", ref_group.as_str()), "Pin third-party actions to a full commit SHA, not a branch or tag, so the code that runs in CI can't change without your knowledge."));
    }
    findings
}

/// A `.env`-style file that shows up in the workspace walk at all means it
/// is NOT covered by `.gitignore` (the walker already applies standard
/// ignore filters) — i.e. it's genuinely committed/trackable.
pub fn scan_env_file_committed(file: &str, filename: &str) -> Option<Finding> {
    let lower = filename.to_ascii_lowercase();
    if !lower.starts_with(".env") {
        return None;
    }
    if ["example", "sample", "template", "dist"].iter().any(|suffix| lower.ends_with(suffix)) {
        return None;
    }
    Some(make_finding(file, 1, "A05-env-file-committed", "medium", "A05", "CWE-540", "high", format!("{filename} is tracked in the repo (not gitignored)"), "Add .env to .gitignore and distribute secrets through a secrets manager or an untracked .env.example template instead."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generic_rule_true_positive_and_true_negative() {
        let positive = "const h = md5(data);\n";
        let negative = "const h = sha256(data);\n";
        assert!(!run_text_rules("a.js", "js", positive).is_empty());
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A02-weak-hash"));
    }

    #[test]
    fn eval_rule_does_not_false_positive_on_evaluate() {
        let content = "function evaluate(x) { return x + 1; }\n";
        assert!(run_text_rules("a.js", "js", content).iter().all(|f| f.rule_id != "A03-eval"));
    }

    #[test]
    fn eval_rule_fires_on_real_eval() {
        let content = "eval(userInput);\n";
        let findings = run_text_rules("a.js", "js", content);
        assert!(findings.iter().any(|f| f.rule_id == "A03-eval"));
    }

    #[test]
    fn shell_exec_interp_true_positive_and_negative() {
        let positive = "child_process.execSync(`rm -rf ${userInput}`);\n";
        let negative = "child_process.execSync('ls -la');\n";
        assert!(run_text_rules("a.js", "js", positive).iter().any(|f| f.rule_id == "A03-shell-exec-interp-js"));
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A03-shell-exec-interp-js"));
    }

    #[test]
    fn cors_wildcard_credentials_combo_true_positive_and_negative() {
        let positive = "app.use(cors({ origin: '*', credentials: true }));\n";
        let negative = "app.use(cors({ origin: '*' }));\n";
        assert!(run_text_rules("a.js", "js", positive).iter().any(|f| f.rule_id == "A01-cors-wildcard-credentials"));
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A01-cors-wildcard-credentials"));
        // The alone-wildcard case still trips the softer A05 rule.
        assert!(run_text_rules("a.js", "js", negative).iter().any(|f| f.rule_id == "A05-cors-wildcard-alone"));
    }

    #[test]
    fn dockerfile_flags_latest_tag_and_root_user() {
        let content = "FROM node:latest\nUSER root\nCMD [\"node\", \"index.js\"]\n";
        let findings = scan_dockerfile("Dockerfile", content);
        assert!(findings.iter().any(|f| f.rule_id == "A05-dockerfile-latest-tag"));
        assert!(findings.iter().any(|f| f.rule_id == "A05-dockerfile-root-user"));
    }

    #[test]
    fn dockerfile_true_negative_pinned_tag_and_non_root_user() {
        let content = "FROM node:20-alpine\nUSER appuser\nCMD [\"node\", \"index.js\"]\n";
        let findings = scan_dockerfile("Dockerfile", content);
        assert!(findings.is_empty());
    }

    #[test]
    fn dockerfile_flags_missing_user_instruction() {
        let content = "FROM node:20-alpine\nCMD [\"node\", \"index.js\"]\n";
        let findings = scan_dockerfile("Dockerfile", content);
        assert!(findings.iter().any(|f| f.rule_id == "A05-dockerfile-root-user"));
    }

    #[test]
    fn plaintext_password_compare_true_positive_and_negative() {
        let positive = "if (password === user.password) { login(); }\n";
        let negative = "if (bcrypt.compareSync(password, user.password)) { login(); }\n";
        assert!(scan_plaintext_password_compare("a.js", positive).len() == 1);
        assert!(scan_plaintext_password_compare("a.js", negative).is_empty());
    }

    #[test]
    fn yaml_unsafe_load_true_positive_and_negative() {
        let positive = "data = yaml.load(stream)\n";
        let negative = "data = yaml.load(stream, Loader=yaml.SafeLoader)\n";
        assert_eq!(scan_yaml_unsafe_load("a.py", positive).len(), 1);
        assert!(scan_yaml_unsafe_load("a.py", negative).is_empty());
    }

    #[test]
    fn unpinned_ci_action_true_positive_and_negative() {
        let positive = "      - uses: actions/checkout@v4\n";
        let negative = "      - uses: actions/checkout@8f4b7f84864484a7bde028afb2ecfd25c2f5a3f8\n";
        assert_eq!(scan_unpinned_ci_actions("ci.yml", positive).len(), 1);
        assert!(scan_unpinned_ci_actions("ci.yml", negative).is_empty());
    }

    #[test]
    fn env_file_committed_flags_dotenv_but_not_example() {
        assert!(scan_env_file_committed("/repo/.env", ".env").is_some());
        assert!(scan_env_file_committed("/repo/.env.example", ".env.example").is_none());
        assert!(scan_env_file_committed("/repo/.env.sample", ".env.sample").is_none());
    }

    #[test]
    fn jwt_alg_none_true_positive_and_negative() {
        let positive = "jwt.verify(token, secret, { algorithms: ['none'] });\n";
        let negative = "jwt.verify(token, secret, { algorithms: ['HS256'] });\n";
        assert!(run_text_rules("a.js", "js", positive).iter().any(|f| f.rule_id == "A07-jwt-alg-none"));
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A07-jwt-alg-none"));
    }

    #[test]
    fn curl_pipe_shell_true_positive_and_negative() {
        let positive = "curl -sSL https://example.com/install.sh | bash\n";
        let negative = "curl -o install.sh https://example.com/install.sh\n";
        assert!(run_text_rules("install.sh", "sh", positive).iter().any(|f| f.rule_id == "A08-curl-pipe-shell"));
        assert!(run_text_rules("install.sh", "sh", negative).iter().all(|f| f.rule_id != "A08-curl-pipe-shell"));
    }

    #[test]
    fn ssrf_true_positive_and_negative() {
        let positive = "fetch(req.query.url);\n";
        let negative = "fetch('https://api.example.com/data');\n";
        assert!(run_text_rules("a.js", "js", positive).iter().any(|f| f.rule_id == "A10-ssrf-fetch-js"));
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A10-ssrf-fetch-js"));
    }

    #[test]
    fn empty_catch_true_positive_and_negative() {
        let positive = "try { risky(); } catch (e) {}\n";
        let negative = "try { risky(); } catch (e) { log(e); }\n";
        assert!(run_text_rules("a.js", "js", positive).iter().any(|f| f.rule_id == "A09-empty-catch"));
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A09-empty-catch"));
    }

    #[test]
    fn secret_logged_true_positive_and_negative() {
        let positive = "console.log('using token', token);\n";
        let negative = "console.log('user logged in');\n";
        assert!(run_text_rules("a.js", "js", positive).iter().any(|f| f.rule_id == "A09-secret-logged-js"));
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A09-secret-logged-js"));
    }

    #[test]
    fn insecure_random_requires_sensitive_keyword_on_the_assignment() {
        let positive = "const sessionToken = Math.random().toString(36);\n";
        let negative = "const x = Math.random();\n";
        assert!(run_text_rules("a.js", "js", positive).iter().any(|f| f.rule_id == "A02-insecure-random-js"));
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A02-insecure-random-js"));
    }

    #[test]
    fn tls_verify_disabled_true_positive_and_negative() {
        let positive = "https.request(url, { rejectUnauthorized: false });\n";
        let negative = "https.request(url, { rejectUnauthorized: true });\n";
        assert!(run_text_rules("a.js", "js", positive).iter().any(|f| f.rule_id == "A02-tls-verify-disabled-js"));
        assert!(run_text_rules("a.js", "js", negative).iter().all(|f| f.rule_id != "A02-tls-verify-disabled-js"));
    }

    #[test]
    fn xss_sinks_true_positive_and_negative() {
        assert!(run_text_rules("a.tsx", "tsx", "<div dangerouslySetInnerHTML={{ __html: raw }} />").iter().any(|f| f.rule_id == "A03-xss-dangerously-set-inner-html"));
        assert!(run_text_rules("a.js", "js", "el.innerHTML = userContent;").iter().any(|f| f.rule_id == "A03-xss-inner-html-assign"));
        assert!(run_text_rules("a.js", "js", "el.innerHTML = '<b>static</b>';").iter().all(|f| f.rule_id != "A03-xss-inner-html-assign"));
    }

    #[test]
    fn debug_enabled_and_default_creds_true_positive_and_negative() {
        assert!(run_text_rules("settings.py", "py", "DEBUG = True\n").iter().any(|f| f.rule_id == "A05-debug-enabled"));
        assert!(run_text_rules("settings.py", "py", "DEBUG = False\n").iter().all(|f| f.rule_id != "A05-debug-enabled"));
        assert!(run_text_rules("a.js", "js", "password: \"admin\"").iter().any(|f| f.rule_id == "A05-hardcoded-default-creds"));
        assert!(run_text_rules("a.js", "js", "password: \"correct-horse-battery-staple\"").iter().all(|f| f.rule_id != "A05-hardcoded-default-creds"));
    }
}
