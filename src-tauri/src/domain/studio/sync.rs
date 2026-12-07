//! Bringing a portable project's files to its folder without passing them through the page (docs/mvs/decisions.md D-33).
//!
//! A Train of a design over 10,000 pictures used to read every picture into the page, hash it there, and then read every file of the folder
//! back to see whether it had changed: two minutes before PyTorch started, though nothing had. Here Rust hashes the pictures where the store
//! keeps them, and compares and copies them into the project folder; the page is told only what it needs (a size, a hash, a status).
//!
//! The statuses are `lib/portable/write.ts` `planWrite`'s, so the page's decisions about edited files are the same ones:
//! `new` (not there), `same` (there, with these bytes), `ours` (there with other bytes, which the index recorded: the exporter wrote them),
//! `edited` (there with other bytes the index did not record: the person changed them) and `foreign` (there, and the index never heard of it).
//! A file that is `new` or `ours` is the writer's to replace; the others are never touched here.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::fsx::{temp_beside, Fsx};

fn err(name: &str, message: impl AsRef<str>) -> String {
    format!("{name}|{}", message.as_ref())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn modified_nanos(meta: &fs::Metadata) -> i128 {
    meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos() as i128).unwrap_or(0)
}

/// Hashes already worked out this session, by file, size and time of last change: a second Train of an unchanged design hashes nothing.
type HashKey = (PathBuf, u64, i128);
static HASHES: LazyLock<Mutex<HashMap<HashKey, Digest32>>> = LazyLock::new(Mutex::default);
const HASHES_KEPT: usize = 200_000;

#[derive(Clone)]
struct Digest32 {
    sha256: String,
    /// The first bytes, for telling what kind of picture it is.
    head: [u8; 16],
    head_len: usize,
}

fn remember(key: HashKey, digest: &Digest32) {
    let mut kept = HASHES.lock().unwrap();
    if kept.len() >= HASHES_KEPT {
        kept.clear();
    }
    kept.insert(key, digest.clone());
}

/// SHA-256 of a file, read once, and its first bytes. Cached.
fn digest_of(path: &Path) -> Result<(Digest32, u64), String> {
    let meta = fs::metadata(path).map_err(|e| err("NotFoundError", format!("{}: {e}", path.display())))?;
    let key = (path.to_path_buf(), meta.len(), modified_nanos(&meta));
    if let Some(known) = HASHES.lock().unwrap().get(&key) {
        return Ok((known.clone(), meta.len()));
    }
    let mut file = File::open(path).map_err(|e| err("NotReadableError", format!("{}: {e}", path.display())))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    let mut head = [0u8; 16];
    let mut head_len = 0usize;
    loop {
        let read = file.read(&mut buffer).map_err(|e| err("NotReadableError", format!("{}: {e}", path.display())))?;
        if read == 0 {
            break;
        }
        if head_len < head.len() {
            let take = (head.len() - head_len).min(read);
            head[head_len..head_len + take].copy_from_slice(&buffer[..take]);
            head_len += take;
        }
        hasher.update(&buffer[..read]);
    }
    let digest = Digest32 { sha256: hex(&hasher.finalize()), head, head_len };
    remember(key, &digest);
    Ok((digest, meta.len()))
}

/// What kind of picture the bytes are, by their first bytes: the same tests, in the same order, as `imageExtension` in `lib/portable/data/exportVersion.ts`.
fn image_extension(head: &[u8], size: u64) -> Option<&'static str> {
    let at = |i: usize| head.get(i).copied();
    if size > 8 && at(0) == Some(0x89) && at(1) == Some(0x50) && at(2) == Some(0x4e) && at(3) == Some(0x47) {
        return Some("png");
    }
    if size > 3 && at(0) == Some(0xff) && at(1) == Some(0xd8) && at(2) == Some(0xff) {
        return Some("jpg");
    }
    if size > 6 && at(0) == Some(0x47) && at(1) == Some(0x49) && at(2) == Some(0x46) {
        return Some("gif");
    }
    if size > 12 && at(0) == Some(0x52) && at(1) == Some(0x49) && at(2) == Some(0x46) && at(3) == Some(0x46) && at(8) == Some(0x57) && at(9) == Some(0x45) && at(10) == Some(0x42) && at(11) == Some(0x50) {
        return Some("webp");
    }
    if size > 2 && at(0) == Some(0x42) && at(1) == Some(0x4d) {
        return Some("bmp");
    }
    None
}

/// Paths from the page, each checked against the allowed folders; the folder of a path is looked up once for all the files in it (a store holds thousands in one).
pub fn resolve_paths(fsx: &Fsx, raw: &[String]) -> Vec<Result<PathBuf, String>> {
    let mut parents: HashMap<PathBuf, Result<PathBuf, String>> = HashMap::new();
    raw.iter()
        .map(|path| {
            let given = Path::new(path);
            let name = given.file_name().ok_or_else(|| err("TypeMismatchError", "That path is not a file."))?;
            let parent = given.parent().ok_or_else(|| err("NotFoundError", "That location has no folder."))?;
            let folder = parents.entry(parent.to_path_buf()).or_insert_with(|| fsx.resolve(&parent.to_string_lossy())).clone()?;
            // The name must be one name, not a way out of the folder.
            if name.to_string_lossy().contains(['/', '\\']) {
                return Err(err("NotAllowedError", "DLWAY can only open files inside the open folder."));
            }
            Ok(folder.join(name))
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImageFact {
    pub size: u64,
    /// Lower-case hex.
    pub sha256: String,
    /// `png`, `jpg`, `gif`, `webp` or `bmp`; null for anything else.
    pub extension: Option<&'static str>,
}

/// What the page needs to know of each picture without reading it: its size, hash and kind. None for a file that is not there (or cannot be read): the page reads it itself, and says so.
pub fn probe_images(paths: Vec<Result<PathBuf, String>>) -> Vec<Option<ImageFact>> {
    paths
        .into_par_iter()
        .map(|path| {
            let (digest, size) = digest_of(&path.ok()?).ok()?;
            Some(ImageFact { size, sha256: digest.sha256, extension: image_extension(&digest.head[..digest.head_len], size) })
        })
        .collect()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncEntry {
    /// Relative to the project folder, `/`-separated.
    pub path: String,
    /// Lower-case hex of the bytes the file should hold.
    pub sha256: String,
    pub size: u64,
    /// A file whose bytes are already on disk (the project's store): Rust copies it when the file is `new` or `ours`. Without it the page writes the file, when it is `new` or `ours`.
    pub from: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutcome {
    pub status: &'static str,
    /// Bytes Rust copied into the file (0 when it copied nothing).
    pub copied: u64,
}

/// A name inside the project folder: plain names between `/`, no way out, nothing a drive or stream name could ride in on.
fn inside(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let bad = || err("NotAllowedError", format!("{relative} is not a file name inside the project folder."));
    if relative.is_empty() || relative.contains(['\\', ':', '\0']) {
        return Err(bad());
    }
    let mut full = root.to_path_buf();
    for part in relative.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.starts_with(super::fsx::TEMP_MARKER) {
            return Err(bad());
        }
        full.push(part);
    }
    Ok(full)
}

fn hash_matches_record(on_disk: &str, recorded: &str) -> bool {
    recorded.strip_prefix("sha256:").is_some_and(|r| r == on_disk)
}

/// Copies `source` to `target` (beside it, then renamed into place) while hashing it; the copy is kept only when it is the bytes the page was told of.
fn copy_checked(source: &Path, target: &Path, want: &SyncEntry) -> Result<u64, String> {
    let temp = temp_beside(target);
    let outcome = (|| {
        let mut input = File::open(source).map_err(|e| err("NotReadableError", format!("{}: {e}", source.display())))?;
        let mut output = File::create(&temp).map_err(|e| err("NotAllowedError", format!("{}: {e}", want.path)))?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0u8; 256 * 1024];
        let mut total = 0u64;
        loop {
            let read = input.read(&mut buffer).map_err(|e| err("NotReadableError", format!("{}: {e}", source.display())))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            output.write_all(&buffer[..read]).map_err(|e| err("QuotaExceededError", format!("{}: {e}", want.path)))?;
            total += read as u64;
        }
        if total != want.size || hex(&hasher.finalize()) != want.sha256 {
            return Err(err("InvalidStateError", format!("{} changed while it was being copied. Train again.", want.path)));
        }
        drop(output);
        fs::rename(&temp, target).map_err(|e| err("NotAllowedError", format!("{}: {e}", want.path)))?;
        Ok(total)
    })();
    if outcome.is_err() {
        let _ = fs::remove_file(&temp);
    }
    outcome
}

/// The paths of a sync, checked against the allowed folders (they need the host); the work itself needs nothing but the disk.
pub struct Prepared {
    root: PathBuf,
    sources: Vec<Option<PathBuf>>,
}

pub fn prepare_sync(fsx: &Fsx, root: &str, entries: &[SyncEntry]) -> Result<Prepared, String> {
    let root = fsx.resolve(root)?;
    if !root.is_dir() {
        return Err(err("NotFoundError", "The project folder was not found."));
    }
    let wanted: Vec<String> = entries.iter().filter_map(|e| e.from.clone()).collect();
    let mut resolved = resolve_paths(fsx, &wanted).into_iter();
    let mut sources = Vec::with_capacity(entries.len());
    for entry in entries {
        sources.push(match entry.from {
            Some(_) => Some(resolved.next().expect("one answer for each source")?),
            None => None,
        });
    }
    Ok(Prepared { root, sources })
}

/// What writing each entry would do to the folder, and the copying of the ones that come from disk and are the writer's to replace. `recorded` is the index's `files` (path to `sha256:<hex>`).
pub fn sync_files(prepared: &Prepared, entries: &[SyncEntry], recorded: &HashMap<String, String>) -> Result<Vec<SyncOutcome>, String> {
    let Prepared { root, sources } = prepared;
    let made: Mutex<HashSet<PathBuf>> = Mutex::default();
    entries
        .par_iter()
        .zip(sources.par_iter())
        .map(|(entry, source)| {
            let target = inside(root, &entry.path)?;
            let status = match fs::metadata(&target) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => "new",
                Err(e) => return Err(err("NotReadableError", format!("{}: {e}", entry.path))),
                Ok(meta) if meta.is_dir() => return Err(err("TypeMismatchError", format!("{} is a folder.", entry.path))),
                Ok(meta) => {
                    let (digest, _) = digest_of(&target)?;
                    if meta.len() == entry.size && digest.sha256 == entry.sha256 {
                        "same"
                    } else {
                        match recorded.get(&entry.path) {
                            None => "foreign",
                            Some(known) if hash_matches_record(&digest.sha256, known) => "ours",
                            Some(_) => "edited",
                        }
                    }
                }
            };
            let mut copied = 0;
            if let (Some(source), "new" | "ours") = (source, status) {
                if let Some(folder) = target.parent() {
                    // Made while the lock is held: a thread that finds the folder listed must find it there.
                    let mut made = made.lock().unwrap();
                    if !made.contains(folder) {
                        fs::create_dir_all(folder).map_err(|e| err("NotAllowedError", format!("{}: {e}", entry.path)))?;
                        made.insert(folder.to_path_buf());
                    }
                }
                copied = copy_checked(source, &target, entry)?;
                if let Ok(meta) = fs::metadata(&target) {
                    remember((target.clone(), meta.len(), modified_nanos(&meta)), &Digest32 { sha256: entry.sha256.clone(), head: [0; 16], head_len: 0 });
                }
            }
            Ok(SyncOutcome { status, copied })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dlway-sync-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    fn fsx_for(root: &Path) -> Fsx {
        let fsx = Fsx::new(&[]);
        fsx.allow(&root.to_string_lossy()).unwrap();
        fsx
    }

    fn sha(bytes: &[u8]) -> String {
        hex(&Sha256::digest(bytes))
    }

    fn png(n: u8) -> Vec<u8> {
        vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, n, n, n]
    }

    fn entry(path: &str, bytes: &[u8], from: Option<&Path>) -> SyncEntry {
        SyncEntry { path: path.to_string(), sha256: sha(bytes), size: bytes.len() as u64, from: from.map(|p| p.to_string_lossy().into_owned()) }
    }

    fn probe(fsx: &Fsx, raw: &[String]) -> Vec<Option<ImageFact>> {
        probe_images(resolve_paths(fsx, raw))
    }

    fn sync_files_in(fsx: &Fsx, root: &str, entries: &[SyncEntry], recorded: &HashMap<String, String>) -> Result<Vec<SyncOutcome>, String> {
        sync_files(&prepare_sync(fsx, root, entries)?, entries, recorded)
    }

    fn statuses(outcomes: &[SyncOutcome]) -> Vec<&'static str> {
        outcomes.iter().map(|o| o.status).collect()
    }

    #[test]
    fn tells_pictures_by_their_first_bytes_as_the_page_does() {
        let root = scratch("probe");
        let fsx = fsx_for(&root);
        let cases: Vec<(&str, Vec<u8>, Option<&str>)> = vec![
            ("a.png", png(1), Some("png")),
            ("b.jpg", vec![0xff, 0xd8, 0xff, 0xe0, 1], Some("jpg")),
            ("c.gif", b"GIF89a-more".to_vec(), Some("gif")),
            ("d.webp", [b"RIFF".as_slice(), &[1, 2, 3, 4], b"WEBPVP8 "].concat(), Some("webp")),
            ("e.bmp", b"BM123".to_vec(), Some("bmp")),
            ("f.txt", b"hello there".to_vec(), None),
            // The page asks for more than the signature: a PNG signature alone (8 bytes) is not a picture.
            ("g.png", png(1)[..8].to_vec(), None),
            ("h.jpg", vec![0xff, 0xd8, 0xff], None),
        ];
        for (name, bytes, _) in &cases {
            fs::write(root.join(name), bytes).unwrap();
        }
        let paths: Vec<String> = cases.iter().map(|(n, _, _)| root.join(n).to_string_lossy().into_owned()).chain([root.join("missing.png").to_string_lossy().into_owned()]).collect();
        let facts = probe(&fsx, &paths);
        for (i, (_, bytes, extension)) in cases.iter().enumerate() {
            let fact = facts[i].as_ref().unwrap_or_else(|| panic!("no facts for {i}"));
            assert_eq!(fact.extension, *extension, "kind of file {i}");
            assert_eq!(fact.size, bytes.len() as u64);
            assert_eq!(fact.sha256, sha(bytes));
        }
        assert!(facts.last().unwrap().is_none(), "a file that is not there has no facts");
        // Nothing outside an allowed folder is read.
        let outside = scratch("outside");
        fs::write(outside.join("x.png"), png(2)).unwrap();
        assert!(probe(&fsx, &[outside.join("x.png").to_string_lossy().into_owned()])[0].is_none());
    }

    #[test]
    fn copies_what_is_new_and_leaves_what_is_the_same_or_the_persons() {
        let root = scratch("project");
        let store = root.join(".dlway").join("store");
        fs::create_dir_all(&store).unwrap();
        let fsx = fsx_for(&root);
        let (a, b) = (png(1), png(2));
        fs::write(store.join("k1"), &a).unwrap();
        fs::write(store.join("k2"), &b).unwrap();
        let runner = b"print('hi')\n".to_vec();
        let entries = vec![
            entry("dlway/datasets/d/v1/images/000000.png", &a, Some(&store.join("k1"))),
            entry("dlway/datasets/d/v1/images/000001.png", &b, Some(&store.join("k2"))),
            entry("dlway/designs/x/runner/train.py", &runner, None),
        ];
        let none = HashMap::new();
        let root_text = root.to_string_lossy().into_owned();

        // First time: both pictures are copied, the runner (the page's to write) is only reported.
        let first = sync_files_in(&fsx, &root_text, &entries, &none).unwrap();
        assert_eq!(statuses(&first), ["new", "new", "new"]);
        assert_eq!(first.iter().map(|o| o.copied).collect::<Vec<_>>(), [a.len() as u64, b.len() as u64, 0]);
        assert_eq!(fs::read(root.join("dlway/datasets/d/v1/images/000001.png")).unwrap(), b);
        assert!(!root.join("dlway/designs/x/runner/train.py").exists(), "the page writes its own files");
        fs::create_dir_all(root.join("dlway/designs/x/runner")).unwrap();
        fs::write(root.join("dlway/designs/x/runner/train.py"), &runner).unwrap();

        // Second time, nothing changed: nothing is copied.
        let second = sync_files_in(&fsx, &root_text, &entries, &none).unwrap();
        assert_eq!(statuses(&second), ["same", "same", "same"]);
        assert!(second.iter().all(|o| o.copied == 0));

        // A picture changed in the store: the file the writer made is replaced, when the index says the writer made it.
        let b2 = png(9);
        fs::write(store.join("k2"), &b2).unwrap();
        let mut changed = entries.clone();
        changed[1] = entry("dlway/datasets/d/v1/images/000001.png", &b2, Some(&store.join("k2")));
        let recorded: HashMap<String, String> = [("dlway/datasets/d/v1/images/000001.png".to_string(), format!("sha256:{}", sha(&b)))].into();
        let third = sync_files_in(&fsx, &root_text, &changed, &recorded).unwrap();
        assert_eq!(statuses(&third), ["same", "ours", "same"]);
        assert_eq!(fs::read(root.join("dlway/datasets/d/v1/images/000001.png")).unwrap(), b2);

        // A file the person edited is never overwritten: it is reported as edited. The same file the index never heard of is foreign.
        fs::write(root.join("dlway/designs/x/runner/train.py"), b"print('mine')\n").unwrap();
        let mut edited = changed.clone();
        edited[2] = entry("dlway/designs/x/runner/train.py", b"print('new runner')\n", None);
        let known: HashMap<String, String> = [("dlway/designs/x/runner/train.py".to_string(), format!("sha256:{}", sha(&runner)))].into();
        assert_eq!(statuses(&sync_files_in(&fsx, &root_text, &edited, &known).unwrap())[2], "edited");
        assert_eq!(statuses(&sync_files_in(&fsx, &root_text, &edited, &none).unwrap())[2], "foreign");
        // …and a picture with the person's bytes in its place is left as it is.
        fs::write(root.join("dlway/datasets/d/v1/images/000000.png"), b"my own picture").unwrap();
        let kept = sync_files_in(&fsx, &root_text, &entries, &none).unwrap();
        assert_eq!(kept[0], SyncOutcome { status: "foreign", copied: 0 });
        assert_eq!(fs::read(root.join("dlway/datasets/d/v1/images/000000.png")).unwrap(), b"my own picture");
    }

    #[test]
    fn refuses_a_copy_that_is_not_the_bytes_it_was_told_of_and_names_that_leave_the_folder() {
        let root = scratch("refuse");
        let store = root.join("store");
        fs::create_dir_all(&store).unwrap();
        let fsx = fsx_for(&root);
        fs::write(store.join("k"), png(1)).unwrap();
        let root_text = root.to_string_lossy().into_owned();
        // The store file is not the picture the page was told of.
        let wrong = entry("images/000000.png", &png(2), Some(&store.join("k")));
        let error = sync_files_in(&fsx, &root_text, &[wrong], &HashMap::new()).unwrap_err();
        assert!(error.contains("changed while it was being copied"), "{error}");
        assert!(!root.join("images/000000.png").exists());
        assert!(fs::read_dir(root.join("images")).map(|d| d.count() == 0).unwrap_or(true), "no half-written copy is left");
        for path in ["../escape.png", "a/../../b.png", "/etc/passwd", "a\\b.png", "C:/x.png", "a//b.png", ""] {
            assert!(sync_files_in(&fsx, &root_text, &[entry(path, b"x", None)], &HashMap::new()).is_err(), "{path} should be refused");
        }
        // A source outside the allowed folders is refused too.
        let outside = scratch("elsewhere");
        fs::write(outside.join("p.png"), png(1)).unwrap();
        assert!(sync_files_in(&fsx, &root_text, &[entry("images/0.png", &png(1), Some(&outside.join("p.png")))], &HashMap::new()).is_err());
    }
}
