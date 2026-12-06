//! File access for the Studio's File System Access polyfill (docs/mvs/03-native-seams.md N-1).
//!
//! Every path goes through [`Fsx::resolve`]: it must be absolute, free of `..`, and, once symbolic links
//! are resolved, inside a folder the IDE allowed (the open project folders and `~/.dlway/studio`).
//! Writes go to a temporary file next to the target and replace it on close, so a reader never sees half
//! of a file.
//!
//! Errors are strings of the form `<DOMException name>|<sentence>` so the WebView can turn them into the
//! exceptions the web code already handles (`NotFoundError`, `TypeMismatchError`, ...).

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;

/// A temporary file being written; the marker is hidden from listings.
pub(super) const TEMP_MARKER: &str = ".dlway-tmp-";
/// The most a single read returns (larger files are read in slices).
const MAX_READ: u64 = 1 << 30;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Stat {
    pub kind: &'static str,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub kind: &'static str,
}

struct WriteSession {
    file: File,
    temp: PathBuf,
    target: PathBuf,
}

pub struct Fsx {
    roots: Mutex<Vec<PathBuf>>,
    /// Single files the person picked outside any allowed folder.
    files: Mutex<Vec<PathBuf>>,
    sessions: Mutex<HashMap<u64, Arc<Mutex<WriteSession>>>>,
    next_id: AtomicU64,
}

fn err(name: &str, message: impl AsRef<str>) -> String {
    format!("{name}|{}", message.as_ref())
}

fn io_err(error: std::io::Error, what: &str) -> String {
    use std::io::ErrorKind::*;
    match error.kind() {
        NotFound => err("NotFoundError", format!("{what} was not found.")),
        PermissionDenied => err("NotAllowedError", format!("DLWAY is not allowed to change {what}.")),
        AlreadyExists => err("InvalidModificationError", format!("{what} already exists.")),
        _ => match error.raw_os_error() {
            // ERROR_DIR_NOT_EMPTY (145) on Windows, ENOTEMPTY (39 / 66) on Linux and macOS.
            Some(145) | Some(39) | Some(66) => err("InvalidModificationError", format!("{what} is not empty.")),
            // ERROR_DISK_FULL (112), ENOSPC (28).
            Some(112) | Some(28) => err("QuotaExceededError", "The disk is full."),
            _ => err("UnknownError", format!("{what}: {error}")),
        },
    }
}

fn kind_of(meta: &fs::Metadata) -> &'static str {
    if meta.is_dir() {
        "directory"
    } else {
        "file"
    }
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl Fsx {
    /// `always_allowed` are folders that exist for the app itself (for example `~/.dlway/studio`); they are created when missing.
    pub fn new(always_allowed: &[PathBuf]) -> Self {
        let fsx = Fsx { roots: Mutex::new(Vec::new()), files: Mutex::new(Vec::new()), sessions: Mutex::new(HashMap::new()), next_id: AtomicU64::new(1) };
        for dir in always_allowed {
            let _ = fs::create_dir_all(dir);
            let _ = fsx.allow(&dir.to_string_lossy());
        }
        fsx
    }

    /// Adds a folder to the allowed set. It must exist and be a folder.
    pub fn allow(&self, root: &str) -> Result<(), String> {
        let path = PathBuf::from(root);
        if !path.is_absolute() {
            return Err(err("NotAllowedError", "DLWAY can only open folders by their full path."));
        }
        let canonical = fs::canonicalize(&path).map_err(|e| io_err(e, "That folder"))?;
        if !canonical.is_dir() {
            return Err(err("TypeMismatchError", "That path is a file, not a folder."));
        }
        // A drive root would turn the guard into no guard at all.
        if canonical.parent().is_none() || canonical.components().filter(|c| matches!(c, Component::Normal(_))).count() == 0 {
            return Err(err("NotAllowedError", "DLWAY will not open a whole drive. Open a project folder instead."));
        }
        let mut roots = self.roots.lock().unwrap();
        if !roots.contains(&canonical) {
            roots.push(canonical);
        }
        Ok(())
    }

    /// Adds one file the person picked (an Open or Save dialog). It may not exist yet, but its folder must.
    pub fn allow_file(&self, raw: &str) -> Result<(), String> {
        let path = PathBuf::from(raw);
        if !path.is_absolute() {
            return Err(err("NotAllowedError", "DLWAY can only open files by their full path."));
        }
        let name = path.file_name().ok_or_else(|| err("TypeMismatchError", "That path is not a file."))?.to_owned();
        let parent = path.parent().ok_or_else(|| err("NotFoundError", "That location has no folder."))?;
        let full = fs::canonicalize(parent).map_err(|e| io_err(e, "The folder of that file"))?.join(name);
        if full.is_dir() {
            return Err(err("TypeMismatchError", "That path is a folder, not a file."));
        }
        let mut files = self.files.lock().unwrap();
        if !files.contains(&full) {
            files.push(full);
        }
        Ok(())
    }

    /// Turns a path from the WebView into a real path inside an allowed folder. The last parts need not exist yet.
    pub fn resolve(&self, raw: &str) -> Result<PathBuf, String> {
        let path = PathBuf::from(raw);
        if !path.is_absolute() {
            return Err(err("NotAllowedError", "DLWAY can only open files by their full path."));
        }
        if path.components().any(|c| matches!(c, Component::ParentDir)) {
            return Err(err("NotAllowedError", "DLWAY can only open files inside the open folder."));
        }
        let mut existing = path.clone();
        let mut tail: Vec<std::ffi::OsString> = Vec::new();
        let base = loop {
            match fs::canonicalize(&existing) {
                Ok(canonical) => break canonical,
                Err(_) => match existing.file_name() {
                    Some(name) => {
                        tail.push(name.to_owned());
                        existing.pop();
                    }
                    None => return Err(err("NotFoundError", "That location was not found.")),
                },
            }
        };
        let mut full = base;
        for name in tail.iter().rev() {
            full.push(name);
        }
        let roots = self.roots.lock().unwrap();
        if roots.iter().any(|root| full.starts_with(root)) || self.files.lock().unwrap().iter().any(|file| *file == full) {
            Ok(full)
        } else {
            Err(err("NotAllowedError", "DLWAY can only open files inside the open folder."))
        }
    }

    fn is_root(&self, full: &Path) -> bool {
        self.roots.lock().unwrap().iter().any(|root| root == full)
    }

    pub fn stat(&self, raw: &str) -> Result<Stat, String> {
        let full = self.resolve(raw)?;
        let meta = fs::metadata(&full).map_err(|e| io_err(e, "That path"))?;
        Ok(Stat { kind: kind_of(&meta), size: if meta.is_dir() { 0 } else { meta.len() }, modified_ms: modified_ms(&meta) })
    }

    pub fn list(&self, raw: &str) -> Result<Vec<Entry>, String> {
        let full = self.resolve(raw)?;
        let reader = fs::read_dir(&full).map_err(|e| {
            if full.is_file() {
                err("TypeMismatchError", "That path is a file, not a folder.")
            } else {
                io_err(e, "That folder")
            }
        })?;
        let mut entries = Vec::new();
        for item in reader.flatten() {
            let name = item.file_name().to_string_lossy().into_owned();
            if name.contains(TEMP_MARKER) {
                continue;
            }
            // A link is reported as what it points at; a broken link is skipped.
            let Ok(meta) = fs::metadata(item.path()) else { continue };
            entries.push(Entry { name, kind: kind_of(&meta) });
        }
        entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(entries)
    }

    pub fn read(&self, raw: &str, offset: u64, length: Option<u64>) -> Result<Vec<u8>, String> {
        let full = self.resolve(raw)?;
        let meta = fs::metadata(&full).map_err(|e| io_err(e, "That file"))?;
        if meta.is_dir() {
            return Err(err("TypeMismatchError", "That path is a folder, not a file."));
        }
        let available = meta.len().saturating_sub(offset);
        let wanted = length.unwrap_or(available).min(available);
        if wanted > MAX_READ {
            return Err(err("NotReadableError", "That file is too large to read in one piece. Read it in parts."));
        }
        let mut file = File::open(&full).map_err(|e| io_err(e, "That file"))?;
        if offset > 0 {
            file.seek(SeekFrom::Start(offset)).map_err(|e| io_err(e, "That file"))?;
        }
        let mut bytes = Vec::with_capacity(wanted as usize);
        file.take(wanted).read_to_end(&mut bytes).map_err(|e| io_err(e, "That file"))?;
        Ok(bytes)
    }

    /// The Data Hub's content hash of a file (docs/native-port/03 step 9), the same the page computes
    /// (`lib/dataHub/storage/hash.ts`): `sha256-<hex>` for a file under 8 MiB, else `mrkl-<hex>` of the SHA-256 of
    /// the concatenated SHA-256 digests of its 8 MiB chunks. Read once, streaming.
    pub fn hash(&self, raw: &str) -> Result<(String, u64), String> {
        hash_file(&self.resolve(raw)?)
    }

    /// Copies a file into the store and hashes it in one pass, so an imported file never passes through the
    /// page (docs/native-port/03 steps 2 and 9). The copy is written beside the target and renamed into place.
    pub fn copy_hashed(&self, from: &str, to: &str) -> Result<(String, u64), String> {
        copy_hashed_paths(&self.resolve(from)?, &self.resolve(to)?)
    }

    pub fn mkdir(&self, raw: &str) -> Result<(), String> {
        let full = self.resolve(raw)?;
        if full.is_file() {
            return Err(err("TypeMismatchError", "A file with that name already exists."));
        }
        fs::create_dir_all(&full).map_err(|e| io_err(e, "That folder"))
    }

    pub fn remove(&self, raw: &str, recursive: bool) -> Result<(), String> {
        let full = self.resolve(raw)?;
        if self.is_root(&full) {
            return Err(err("NoModificationAllowedError", "DLWAY will not delete the project folder itself."));
        }
        let meta = fs::symlink_metadata(&full).map_err(|e| io_err(e, "That path"))?;
        if meta.is_dir() {
            if recursive {
                fs::remove_dir_all(&full).map_err(|e| io_err(e, "That folder"))
            } else {
                fs::remove_dir(&full).map_err(|e| io_err(e, "That folder"))
            }
        } else {
            fs::remove_file(&full).map_err(|e| io_err(e, "That file"))
        }
    }

    /// Starts writing `raw`. Nothing is visible at the target until [`Fsx::write_close`].
    pub fn write_open(&self, raw: &str, keep_existing: bool) -> Result<u64, String> {
        let target = self.resolve(raw)?;
        let parent = target.parent().ok_or_else(|| err("NotFoundError", "That location has no folder."))?;
        if !parent.is_dir() {
            return Err(err("NotFoundError", "The folder for that file does not exist."));
        }
        if target.is_dir() {
            return Err(err("TypeMismatchError", "A folder with that name already exists."));
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let temp = parent.join(format!("{name}{TEMP_MARKER}{id}"));
        if keep_existing && target.is_file() {
            fs::copy(&target, &temp).map_err(|e| io_err(e, "That file"))?;
        }
        let file = OpenOptions::new().create(true).write(true).read(true).truncate(!keep_existing).open(&temp).map_err(|e| io_err(e, "That file"))?;
        self.sessions.lock().unwrap().insert(id, Arc::new(Mutex::new(WriteSession { file, temp, target })));
        Ok(id)
    }

    fn session(&self, id: u64) -> Result<Arc<Mutex<WriteSession>>, String> {
        self.sessions.lock().unwrap().get(&id).cloned().ok_or_else(|| err("InvalidStateError", "That write was already finished."))
    }

    /// Writes at `position`, or after the previous write when it is `None`.
    pub fn write(&self, id: u64, position: Option<u64>, bytes: &[u8]) -> Result<(), String> {
        let session = self.session(id)?;
        let mut session = session.lock().unwrap();
        if let Some(position) = position {
            session.file.seek(SeekFrom::Start(position)).map_err(|e| io_err(e, "That file"))?;
        }
        session.file.write_all(bytes).map_err(|e| io_err(e, "That file"))
    }

    pub fn write_truncate(&self, id: u64, size: u64) -> Result<(), String> {
        let session = self.session(id)?;
        let session = session.lock().unwrap();
        session.file.set_len(size).map_err(|e| io_err(e, "That file"))
    }

    /// Finishes the write: the new content replaces the target in one step.
    pub fn write_close(&self, id: u64) -> Result<(), String> {
        let session = self.sessions.lock().unwrap().remove(&id).ok_or_else(|| err("InvalidStateError", "That write was already finished."))?;
        let session = Arc::try_unwrap(session).map_err(|_| err("InvalidStateError", "That write is still in use."))?.into_inner().unwrap();
        let WriteSession { mut file, temp, target } = session;
        let finished = file.flush().and_then(|_| file.sync_all());
        drop(file);
        if let Err(e) = finished {
            let _ = fs::remove_file(&temp);
            return Err(io_err(e, "That file"));
        }
        fs::rename(&temp, &target).map_err(|e| {
            let _ = fs::remove_file(&temp);
            io_err(e, "That file")
        })
    }

    pub fn write_abort(&self, id: u64) -> Result<(), String> {
        if let Some(session) = self.sessions.lock().unwrap().remove(&id) {
            if let Ok(session) = Arc::try_unwrap(session) {
                let session = session.into_inner().unwrap();
                drop(session.file);
                let _ = fs::remove_file(&session.temp);
            }
        }
        Ok(())
    }

    /// Free bytes on the drive holding `raw`.
    pub fn disk_free(&self, raw: &str) -> Result<u64, String> {
        let full = self.resolve(raw)?;
        let disks = sysinfo::Disks::new_with_refreshed_list();
        disks
            .list()
            .iter()
            .filter(|d| full.starts_with(d.mount_point()) || fs::canonicalize(d.mount_point()).map(|m| full.starts_with(m)).unwrap_or(false))
            .max_by_key(|d| d.mount_point().as_os_str().len())
            .map(|d| d.available_space())
            .ok_or_else(|| err("UnknownError", "The free space of that drive could not be read."))
    }
}

/// The hash scheme of `lib/dataHub/storage/hash.ts`, over a reader; also writes what it reads to `copy`.
pub const HASH_CHUNK: usize = 8 * 1024 * 1024;

pub fn content_hash(mut input: impl Read, mut copy: Option<&mut File>) -> Result<(String, u64), String> {
    use sha2::{Digest, Sha256};
    let mut buffer = vec![0u8; 1 << 20];
    let mut chunk = Sha256::new();
    let mut in_chunk = 0usize;
    let mut digests: Vec<u8> = Vec::new();
    let mut full_chunks = 0usize;
    let mut total = 0u64;
    loop {
        let read = input.read(&mut buffer).map_err(|e| io_err(e, "That file"))?;
        if read == 0 {
            break;
        }
        if let Some(out) = copy.as_deref_mut() {
            out.write_all(&buffer[..read]).map_err(|e| io_err(e, "The copy"))?;
        }
        total += read as u64;
        let mut offset = 0;
        while offset < read {
            let take = (HASH_CHUNK - in_chunk).min(read - offset);
            chunk.update(&buffer[offset..offset + take]);
            in_chunk += take;
            offset += take;
            if in_chunk == HASH_CHUNK {
                digests.extend_from_slice(&std::mem::take(&mut chunk).finalize());
                full_chunks += 1;
                in_chunk = 0;
            }
        }
    }
    let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    if full_chunks == 0 {
        return Ok((format!("sha256-{}", hex(&chunk.finalize())), total));
    }
    if in_chunk > 0 {
        digests.extend_from_slice(&chunk.finalize());
    }
    Ok((format!("mrkl-{}", hex(&Sha256::digest(&digests))), total))
}

/// `Fsx::hash` on a path already checked.
pub fn hash_file(full: &Path) -> Result<(String, u64), String> {
    let file = File::open(full).map_err(|e| io_err(e, "That file"))?;
    content_hash(file, None)
}

/// `Fsx::copy_hashed` on paths already checked.
pub fn copy_hashed_paths(source: &Path, target: &Path) -> Result<(String, u64), String> {
    if target.exists() {
        return Err(err("InvalidModificationError", "Something is already there."));
    }
    let temp = temp_beside(target);
    let input = File::open(source).map_err(|e| io_err(e, "That file"))?;
    let mut output = File::create(&temp).map_err(|e| io_err(e, "The copy"))?;
    let result = content_hash(input, Some(&mut output)).and_then(|done| {
        output.sync_all().map_err(|e| io_err(e, "The copy"))?;
        drop(output);
        fs::rename(&temp, target).map_err(|e| io_err(e, "The copy"))?;
        Ok(done)
    });
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

pub(super) fn temp_beside(target: &Path) -> PathBuf {
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    target.with_file_name(format!("{TEMP_MARKER}{}-{name}", std::process::id()))
}


#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dlway-fsx-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    fn path(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    fn fsx_for(root: &Path) -> Fsx {
        let fsx = Fsx::new(&[]);
        fsx.allow(&path(root)).unwrap();
        fsx
    }

    #[test]
    fn hashes_like_the_page_does_and_copies_in_one_pass() {
        use sha2::{Digest, Sha256};
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        let root = scratch("hash");
        let fsx = fsx_for(&root);
        // Under one chunk: the plain SHA-256.
        fs::write(root.join("small.csv"), b"a,b\n1,2\n").unwrap();
        let (small, size) = fsx.hash(&path(&root.join("small.csv"))).unwrap();
        assert_eq!(small, format!("sha256-{}", hex(&Sha256::digest(b"a,b\n1,2\n"))));
        assert_eq!(size, 8);
        assert_eq!(fsx.hash(&path(&root.join("small.csv"))).unwrap().0, small);
        fs::write(root.join("empty"), b"").unwrap();
        assert_eq!(fsx.hash(&path(&root.join("empty"))).unwrap().0, format!("sha256-{}", hex(&Sha256::digest(b""))));
        // Exactly one chunk, and a chunk and a bit: digests of the chunks, hashed.
        let big: Vec<u8> = (0..HASH_CHUNK + 1000).map(|i| (i % 251) as u8).collect();
        fs::write(root.join("one.bin"), &big[..HASH_CHUNK]).unwrap();
        assert_eq!(fsx.hash(&path(&root.join("one.bin"))).unwrap().0, format!("mrkl-{}", hex(&Sha256::digest(Sha256::digest(&big[..HASH_CHUNK])))));
        fs::write(root.join("more.bin"), &big).unwrap();
        let mut both = Sha256::digest(&big[..HASH_CHUNK]).to_vec();
        both.extend_from_slice(&Sha256::digest(&big[HASH_CHUNK..]));
        let expected = format!("mrkl-{}", hex(&Sha256::digest(&both)));
        assert_eq!(fsx.hash(&path(&root.join("more.bin"))).unwrap().0, expected);
        // The copy has the same bytes and the same hash, and refuses to replace a file.
        let target = root.join("store").join("key1");
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        let (copied, n) = fsx.copy_hashed(&path(&root.join("more.bin")), &path(&target)).unwrap();
        assert_eq!((copied.as_str(), n), (expected.as_str(), big.len() as u64));
        assert_eq!(fs::read(&target).unwrap(), big);
        assert!(fsx.copy_hashed(&path(&root.join("small.csv")), &path(&target)).is_err());
        let outside = scratch("hash-outside");
        fs::write(outside.join("x"), b"x").unwrap();
        assert!(fsx.copy_hashed(&path(&outside.join("x")), &path(&root.join("store").join("k2"))).is_err());
    }

    #[test]
    fn allows_paths_inside_the_root_and_denies_the_rest() {
        let root = scratch("guard");
        let outside = scratch("outside");
        let fsx = fsx_for(&root);
        assert!(fsx.resolve(&path(&root.join("a.txt"))).is_ok());
        assert!(fsx.resolve(&path(&root.join("new").join("deeper").join("b.txt"))).is_ok());
        assert!(fsx.resolve(&path(&outside.join("a.txt"))).unwrap_err().starts_with("NotAllowedError|"));
        assert!(fsx.resolve("relative/path.txt").unwrap_err().starts_with("NotAllowedError|"));
        let sep = std::path::MAIN_SEPARATOR;
        let dotdot = format!("{}{sep}..{sep}{}", path(&root), outside.file_name().unwrap().to_string_lossy());
        assert!(fsx.resolve(&dotdot).unwrap_err().starts_with("NotAllowedError|"));
    }

    #[test]
    fn a_picked_file_outside_the_root_is_allowed_alone() {
        let root = scratch("pick-root");
        let elsewhere = scratch("pick-else");
        fs::write(elsewhere.join("picked.csv"), "a,b").unwrap();
        fs::write(elsewhere.join("other.csv"), "c,d").unwrap();
        let fsx = fsx_for(&root);
        assert!(fsx.read(&path(&elsewhere.join("picked.csv")), 0, None).is_err());
        fsx.allow_file(&path(&elsewhere.join("picked.csv"))).unwrap();
        assert_eq!(fsx.read(&path(&elsewhere.join("picked.csv")), 0, None).unwrap(), b"a,b");
        assert!(fsx.read(&path(&elsewhere.join("other.csv")), 0, None).is_err());
        // A Save dialog names a file that does not exist yet.
        fsx.allow_file(&path(&elsewhere.join("new.csv"))).unwrap();
        let id = fsx.write_open(&path(&elsewhere.join("new.csv")), false).unwrap();
        fsx.write_close(id).unwrap();
        assert!(elsewhere.join("new.csv").exists());
    }

    #[test]
    fn refuses_to_allow_a_drive_root() {
        let fsx = Fsx::new(&[]);
        let root = if cfg!(windows) { "C:\\" } else { "/" };
        assert!(fsx.allow(root).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_out_of_the_root_is_denied() {
        let root = scratch("link-root");
        let outside = scratch("link-outside");
        fs::write(outside.join("secret.txt"), b"secret").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("escape")).unwrap();
        let fsx = fsx_for(&root);
        assert!(fsx.read(&path(&root.join("escape").join("secret.txt")), 0, None).unwrap_err().starts_with("NotAllowedError|"));
    }

    #[test]
    fn reads_whole_files_and_ranges() {
        let root = scratch("read");
        fs::write(root.join("a.bin"), (0u8..100).collect::<Vec<_>>()).unwrap();
        let fsx = fsx_for(&root);
        let file = path(&root.join("a.bin"));
        assert_eq!(fsx.read(&file, 0, None).unwrap().len(), 100);
        assert_eq!(fsx.read(&file, 10, Some(5)).unwrap(), vec![10, 11, 12, 13, 14]);
        assert_eq!(fsx.read(&file, 98, Some(50)).unwrap(), vec![98, 99]);
        assert!(fsx.read(&path(&root.join("missing")), 0, None).unwrap_err().starts_with("NotFoundError|"));
        assert!(fsx.read(&path(&root), 0, None).unwrap_err().starts_with("TypeMismatchError|"));
    }

    #[test]
    fn lists_stats_makes_and_removes() {
        let root = scratch("tree");
        let fsx = fsx_for(&root);
        fsx.mkdir(&path(&root.join("data").join("raw"))).unwrap();
        fs::write(root.join("data").join("a.csv"), "x").unwrap();
        let names: Vec<_> = fsx.list(&path(&root.join("data"))).unwrap().into_iter().map(|e| (e.name, e.kind)).collect();
        assert_eq!(names, vec![("a.csv".to_string(), "file"), ("raw".to_string(), "directory")]);
        assert_eq!(fsx.stat(&path(&root.join("data").join("a.csv"))).unwrap().size, 1);
        assert!(fsx.remove(&path(&root.join("data")), false).unwrap_err().starts_with("InvalidModificationError|"));
        fsx.remove(&path(&root.join("data")), true).unwrap();
        assert!(fsx.stat(&path(&root.join("data"))).unwrap_err().starts_with("NotFoundError|"));
    }

    #[test]
    fn will_not_delete_the_project_folder_itself() {
        let root = scratch("root-remove");
        let fsx = fsx_for(&root);
        assert!(fsx.remove(&path(&root), true).unwrap_err().starts_with("NoModificationAllowedError|"));
        assert!(root.exists());
    }

    #[test]
    fn a_write_is_invisible_until_it_is_closed_and_then_replaces_the_file() {
        let root = scratch("write");
        let fsx = fsx_for(&root);
        let target = root.join("out.txt");
        fs::write(&target, "old").unwrap();
        let id = fsx.write_open(&path(&target), false).unwrap();
        fsx.write(id, None, b"new ").unwrap();
        fsx.write(id, None, b"content").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "old");
        // The temporary file does not show up in listings.
        assert_eq!(fsx.list(&path(&root)).unwrap().len(), 1);
        fsx.write_close(id).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "new content");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    }

    #[test]
    fn keep_existing_and_positioned_writes() {
        let root = scratch("keep");
        let fsx = fsx_for(&root);
        let target = root.join("f.txt");
        fs::write(&target, "hello world").unwrap();
        let id = fsx.write_open(&path(&target), true).unwrap();
        fsx.write(id, Some(6), b"WORLD").unwrap();
        fsx.write_close(id).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "hello WORLD");
        let id = fsx.write_open(&path(&target), true).unwrap();
        fsx.write_truncate(id, 5).unwrap();
        fsx.write_close(id).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "hello");
    }

    #[test]
    fn an_aborted_write_leaves_the_file_and_no_leftovers() {
        let root = scratch("abort");
        let fsx = fsx_for(&root);
        let target = root.join("f.txt");
        fs::write(&target, "keep").unwrap();
        let id = fsx.write_open(&path(&target), false).unwrap();
        fsx.write(id, None, b"discard").unwrap();
        fsx.write_abort(id).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        assert!(fsx.write(id, None, b"late").unwrap_err().starts_with("InvalidStateError|"));
        assert!(fsx.write_close(id).is_err());
    }

    #[test]
    fn sessions_on_different_files_do_not_interfere() {
        let root = scratch("concurrent");
        let fsx = fsx_for(&root);
        let a = fsx.write_open(&path(&root.join("a.txt")), false).unwrap();
        let b = fsx.write_open(&path(&root.join("b.txt")), false).unwrap();
        fsx.write(a, None, b"aaa").unwrap();
        fsx.write(b, None, b"bbb").unwrap();
        fsx.write_close(b).unwrap();
        fsx.write_close(a).unwrap();
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "aaa");
        assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "bbb");
    }

    #[test]
    fn writing_into_a_missing_folder_or_over_a_folder_fails_clearly() {
        let root = scratch("bad-write");
        let fsx = fsx_for(&root);
        fs::create_dir(root.join("dir")).unwrap();
        assert!(fsx.write_open(&path(&root.join("nope").join("f.txt")), false).unwrap_err().starts_with("NotFoundError|"));
        assert!(fsx.write_open(&path(&root.join("dir")), false).unwrap_err().starts_with("TypeMismatchError|"));
    }

    #[test]
    fn reports_free_disk_space() {
        let root = scratch("free");
        let fsx = fsx_for(&root);
        assert!(fsx.disk_free(&path(&root)).unwrap() > 0);
    }
}
