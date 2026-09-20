//! Image Optimizer — in-process WebP/AVIF conversion. Every encode/decode
//! runs inside this process via `image`/`webp`/`ravif` — no npx, no imagemin,
//! works fully offline. See catalog/plans/10-image-optimizer.md.

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use image::{imageops::FilterType, DynamicImage};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use tauri::{AppHandle, Emitter};

const SOURCE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "bmp", "tiff", "tif"];
const MAX_IMAGES: usize = 5000;
/// Above this pixel count, `estimate()` encodes a downscaled probe instead of
/// the full image and scales the result — full encodes of large photos are
/// too slow for a debounced "as you drag the quality slider" estimate.
const DOWNSCALE_THRESHOLD_PX: u64 = 4_000_000;
const PROBE_TARGET_PX: u32 = 1_000_000;
const COMPARE_MAX_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageEntry {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub size: u64,
    pub format: String,
    pub has_webp: bool,
    pub has_avif: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub images: Vec<ImageEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageEstimate {
    pub path: String,
    pub format: String,
    pub quality: u8,
    pub lossless: bool,
    pub estimated_size: u64,
    pub exact: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum OutputMode {
    Alongside,
    Dir { dir: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertRequest {
    pub files: Vec<String>,
    pub format: String, // "webp" | "avif" | "both"
    pub quality: u8,
    pub lossless: bool,
    pub avif_speed: u8,
    pub output: OutputMode,
}

// `format` isn't in the original plan's data model (one item was assumed to
// carry one format), but the toolbar offers "Both" — encoding to WebP *and*
// AVIF per file needs two independently reportable results, so each item is
// tagged with which encode it's reporting on.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertResultItem {
    pub path: String,
    pub format: String,
    pub out_path: Option<String>,
    pub out_size: Option<u64>,
    pub skipped: Option<String>, // "larger" | "error"
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertProgressEvent {
    pub done: usize,
    pub total: usize,
    pub item: ConvertResultItem,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompareResult {
    pub encoded_base64: String,
    pub encoded_size: u64,
    /// Mean-abs-pixel-diff % against the original, on a shared probe
    /// resolution — an honest, simple metric, not SSIM. `None` for AVIF:
    /// round-tripping requires a native AV1 decoder we deliberately didn't
    /// add (ravif encodes only; `image`'s avif decode needs `dav1d`, a heavy
    /// C dependency out of scope for this comparison-only feature).
    pub diff_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImgOptState {
    pub format: String,
    pub quality: u8,
    pub lossless: bool,
    pub avif_speed: u8,
    pub output: OutputMode,
}

impl Default for ImgOptState {
    fn default() -> Self {
        ImgOptState {
            format: "webp".to_string(),
            quality: 80,
            lossless: false,
            avif_speed: 6,
            output: OutputMode::Alongside,
        }
    }
}

static CANCEL_FLAG: LazyLock<AtomicBool> = LazyLock::new(|| AtomicBool::new(false));

fn module_dir(root: &Path) -> PathBuf {
    root.join(".dlway").join("modules").join("image-optimizer")
}

fn lexically_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn guarded_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let root_norm = lexically_normalize(root);
    let candidate = lexically_normalize(&root.join(rel));
    if !candidate.starts_with(&root_norm) {
        return Err("path must stay inside the workspace root".to_string());
    }
    Ok(candidate)
}

// --- EXIF orientation -------------------------------------------------

/// Scans a JPEG's marker segments for an APP1 `Exif` block and returns the
/// Orientation tag (1-8) if present. `image` doesn't apply EXIF orientation
/// automatically, so phone photos would otherwise come out sideways.
fn read_jpeg_exif_orientation(bytes: &[u8]) -> Option<u16> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let mut i = 2;
    while i + 4 <= bytes.len() {
        if bytes[i] != 0xFF {
            break;
        }
        let marker = bytes[i + 1];
        if marker == 0xD8 || marker == 0xD9 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            i += 2;
            continue;
        }
        if marker == 0xDA {
            break; // start of scan — no more APPn segments follow
        }
        let seg_len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
        if seg_len < 2 || i + 2 + seg_len > bytes.len() {
            break;
        }
        if marker == 0xE1 {
            let seg = &bytes[i + 4..i + 2 + seg_len];
            if seg.len() > 6 && &seg[0..6] == b"Exif\0\0" {
                if let Some(o) = parse_tiff_orientation(&seg[6..]) {
                    return Some(o);
                }
            }
        }
        i += 2 + seg_len;
    }
    None
}

fn parse_tiff_orientation(tiff: &[u8]) -> Option<u16> {
    if tiff.len() < 8 {
        return None;
    }
    let little_endian = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let read_u16 = |b: &[u8]| -> u16 {
        if little_endian {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        }
    };
    let read_u32 = |b: &[u8]| -> u32 {
        if little_endian {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    };
    let ifd0_offset = read_u32(&tiff[4..8]) as usize;
    if ifd0_offset + 2 > tiff.len() {
        return None;
    }
    let entry_count = read_u16(&tiff[ifd0_offset..ifd0_offset + 2]) as usize;
    let mut off = ifd0_offset + 2;
    for _ in 0..entry_count {
        if off + 12 > tiff.len() {
            break;
        }
        let tag = read_u16(&tiff[off..off + 2]);
        if tag == 0x0112 {
            let value = read_u16(&tiff[off + 8..off + 10]);
            return Some(value);
        }
        off += 12;
    }
    None
}

fn apply_orientation(img: DynamicImage, orientation: u16) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

fn decode_with_orientation(path: &Path) -> Result<DynamicImage, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    decode_bytes_with_orientation(&bytes, path)
}

fn decode_bytes_with_orientation(bytes: &[u8], path_for_errors: &Path) -> Result<DynamicImage, String> {
    let img = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?
        .decode()
        .map_err(|e| format!("couldn't decode {}: {e}", path_for_errors.display()))?;
    Ok(match read_jpeg_exif_orientation(bytes) {
        Some(o) if o != 1 => apply_orientation(img, o),
        _ => img,
    })
}

// --- encoding -----------------------------------------------------------

fn encode_webp(img: &DynamicImage, quality: u8, lossless: bool) -> Vec<u8> {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let encoder = webp::Encoder::from_rgba(rgba.as_raw(), w, h);
    let mem = if lossless {
        encoder.encode_lossless()
    } else {
        encoder.encode(quality as f32)
    };
    mem.to_vec()
}

fn encode_avif(img: &DynamicImage, quality: u8, speed: u8) -> Result<Vec<u8>, String> {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let pixels: Vec<rgb::RGBA8> = rgba
        .pixels()
        .map(|p| rgb::RGBA8::new(p[0], p[1], p[2], p[3]))
        .collect();
    let buf = ravif::Img::new(pixels.as_slice(), w as usize, h as usize);
    let encoded = ravif::Encoder::new()
        .with_quality(quality as f32)
        .with_speed(speed.clamp(1, 10))
        .encode_rgba(buf)
        .map_err(|e| e.to_string())?;
    Ok(encoded.avif_file)
}

fn encode_for_format(img: &DynamicImage, format: &str, quality: u8, lossless: bool, avif_speed: u8) -> Result<Vec<u8>, String> {
    match format {
        "avif" => encode_avif(img, quality, avif_speed),
        _ => Ok(encode_webp(img, quality, lossless)),
    }
}

fn probe_dimensions(w: u32, h: u32, target_px: u32) -> (u32, u32) {
    let current = (w as u64) * (h as u64);
    if current == 0 || current <= target_px as u64 {
        return (w.max(1), h.max(1));
    }
    let scale = (target_px as f64 / current as f64).sqrt();
    (
        ((w as f64 * scale).round() as u32).max(1),
        ((h as f64 * scale).round() as u32).max(1),
    )
}

fn should_skip_as_larger(encoded_len: u64, original_size: u64) -> bool {
    original_size > 0 && encoded_len >= original_size
}

fn exceeds_compare_guard(size: u64) -> bool {
    size > COMPARE_MAX_BYTES
}

// --- scan -----------------------------------------------------------

fn scan_with_limit(root: &Path, max: usize) -> ScanResult {
    let mut images = Vec::new();
    let mut truncated = false;

    let walker = ignore::WalkBuilder::new(root)
        .standard_filters(true)
        .max_depth(Some(20))
        .build();

    for entry in walker.flatten() {
        if images.len() >= max {
            truncated = true;
            break;
        }
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        let ext = match path.extension().and_then(|e| e.to_str()) {
            Some(e) => e.to_lowercase(),
            None => continue,
        };
        if !SOURCE_EXTS.contains(&ext.as_str()) {
            continue;
        }

        let dims = image::ImageReader::open(path)
            .ok()
            .and_then(|r| r.with_guessed_format().ok())
            .and_then(|r| r.into_dimensions().ok());
        let Some((width, height)) = dims else { continue };
        let Ok(meta) = path.metadata() else { continue };

        let rel = path
            .strip_prefix(root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");

        images.push(ImageEntry {
            path: rel,
            width,
            height,
            size: meta.len(),
            format: ext,
            has_webp: path.with_extension("webp").is_file(),
            has_avif: path.with_extension("avif").is_file(),
        });
    }

    ScanResult { images, truncated }
}

pub fn scan(root: &Path) -> ScanResult {
    scan_with_limit(root, MAX_IMAGES)
}

// --- estimate -----------------------------------------------------------

pub fn estimate(root: &Path, rel_path: &str, format: &str, quality: u8, lossless: bool) -> Result<ImageEstimate, String> {
    let full = guarded_path(root, rel_path)?;
    let img = decode_with_orientation(&full)?;
    let (w, h) = (img.width(), img.height());
    let pixel_count = (w as u64) * (h as u64);

    let (probe_img, exact) = if pixel_count > DOWNSCALE_THRESHOLD_PX {
        let (pw, ph) = probe_dimensions(w, h, PROBE_TARGET_PX);
        (img.resize(pw, ph, FilterType::Lanczos3), false)
    } else {
        (img, true)
    };

    let probe_pixels = ((probe_img.width() as u64) * (probe_img.height() as u64)).max(1);
    let encoded_len = encode_for_format(&probe_img, format, quality, lossless, 6)?.len() as u64;

    let estimated_size = if exact {
        encoded_len
    } else {
        ((encoded_len as f64) * (pixel_count as f64 / probe_pixels as f64)).round() as u64
    };

    Ok(ImageEstimate {
        path: rel_path.to_string(),
        format: format.to_string(),
        quality,
        lossless,
        estimated_size,
        exact,
    })
}

// --- convert -----------------------------------------------------------

fn convert_one_sync(root: &Path, rel: &str, format: &str, request: &ConvertRequest) -> ConvertResultItem {
    let mk_err = |msg: String| ConvertResultItem {
        path: rel.to_string(),
        format: format.to_string(),
        out_path: None,
        out_size: None,
        skipped: None,
        error: Some(msg),
    };

    let full = match guarded_path(root, rel) {
        Ok(p) => p,
        Err(e) => return mk_err(e),
    };
    let original_size = full.metadata().map(|m| m.len()).unwrap_or(0);
    let img = match decode_with_orientation(&full) {
        Ok(i) => i,
        Err(e) => return mk_err(e),
    };

    let encoded = match encode_for_format(&img, format, request.quality, request.lossless, request.avif_speed) {
        Ok(b) => b,
        Err(e) => return mk_err(e),
    };
    let encoded_len = encoded.len() as u64;

    if should_skip_as_larger(encoded_len, original_size) {
        return ConvertResultItem {
            path: rel.to_string(),
            format: format.to_string(),
            out_path: None,
            out_size: Some(encoded_len),
            skipped: Some("larger".to_string()),
            error: None,
        };
    }

    let out_dir = match &request.output {
        OutputMode::Alongside => full.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| root.to_path_buf()),
        OutputMode::Dir { dir } => match guarded_path(root, dir) {
            Ok(d) => {
                let rel_parent = Path::new(rel).parent().unwrap_or_else(|| Path::new(""));
                d.join(rel_parent)
            }
            Err(e) => return mk_err(e),
        },
    };

    if let Err(e) = std::fs::create_dir_all(&out_dir) {
        return mk_err(format!("couldn't create output directory: {e}"));
    }

    let stem = full.file_stem().and_then(|s| s.to_str()).unwrap_or("image");
    let out_path = out_dir.join(format!("{stem}.{format}"));
    let tmp_path = out_dir.join(format!("{stem}.{format}.tmp"));

    if let Err(e) = std::fs::write(&tmp_path, &encoded) {
        return mk_err(format!("couldn't write output: {e}"));
    }
    if let Err(e) = std::fs::rename(&tmp_path, &out_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return mk_err(format!("couldn't finalize output: {e}"));
    }

    let out_rel = out_path
        .strip_prefix(root)
        .unwrap_or(&out_path)
        .to_string_lossy()
        .replace('\\', "/");

    ConvertResultItem {
        path: rel.to_string(),
        format: format.to_string(),
        out_path: Some(out_rel),
        out_size: Some(encoded_len),
        skipped: None,
        error: None,
    }
}

pub fn cancel_convert() {
    CANCEL_FLAG.store(true, Ordering::SeqCst);
}

pub async fn convert(app: AppHandle, root: PathBuf, request: ConvertRequest) {
    CANCEL_FLAG.store(false, Ordering::SeqCst);

    let formats: Vec<String> = match request.format.as_str() {
        "both" => vec!["webp".to_string(), "avif".to_string()],
        other => vec![other.to_string()],
    };
    let jobs: Vec<(String, String)> = request
        .files
        .iter()
        .flat_map(|f| formats.iter().map(move |fmt| (f.clone(), fmt.clone())))
        .collect();
    let total = jobs.len();

    for (i, (rel, fmt)) in jobs.into_iter().enumerate() {
        if CANCEL_FLAG.load(Ordering::SeqCst) {
            break;
        }
        let root2 = root.clone();
        let request2 = request.clone();
        let rel_for_err = rel.clone();
        let fmt_for_err = fmt.clone();
        let item = match tokio::task::spawn_blocking(move || convert_one_sync(&root2, &rel, &fmt, &request2)).await {
            Ok(item) => item,
            Err(_) => ConvertResultItem {
                path: rel_for_err,
                format: fmt_for_err,
                out_path: None,
                out_size: None,
                skipped: Some("error".to_string()),
                error: Some("conversion task panicked".to_string()),
            },
        };
        let _ = app.emit(
            "imgopt-progress",
            ConvertProgressEvent { done: i + 1, total, item },
        );
    }
}

// --- compare -----------------------------------------------------------

fn mean_abs_diff_pct(original: &DynamicImage, round_tripped: &DynamicImage) -> f64 {
    let target = PROBE_TARGET_PX.min(((original.width() as u64) * (original.height() as u64)).min(u32::MAX as u64) as u32);
    let (pw, ph) = probe_dimensions(original.width(), original.height(), target);
    let pa = original.resize_exact(pw, ph, FilterType::Triangle).to_rgb8();
    let pb = round_tripped.resize_exact(pw, ph, FilterType::Triangle).to_rgb8();

    let mut total_diff: u64 = 0;
    let count = (pw as u64) * (ph as u64) * 3;
    for (pa_px, pb_px) in pa.pixels().zip(pb.pixels()) {
        for c in 0..3 {
            total_diff += (pa_px[c] as i32 - pb_px[c] as i32).unsigned_abs() as u64;
        }
    }
    if count == 0 {
        return 0.0;
    }
    (total_diff as f64 / count as f64 / 255.0) * 100.0
}

pub fn compare(root: &Path, rel: &str, format: &str, quality: u8, avif_speed: u8) -> Result<CompareResult, String> {
    let full = guarded_path(root, rel)?;
    let img = decode_with_orientation(&full)?;

    let (encoded, diff_pct) = match format {
        "avif" => {
            let bytes = encode_avif(&img, quality, avif_speed)?;
            (bytes, None)
        }
        _ => {
            let bytes = encode_webp(&img, quality, false);
            let round_tripped = image::load_from_memory_with_format(&bytes, image::ImageFormat::WebP)
                .map_err(|e| format!("couldn't decode encoded preview: {e}"))?;
            let diff = mean_abs_diff_pct(&img, &round_tripped);
            (bytes, Some(diff))
        }
    };

    if exceeds_compare_guard(encoded.len() as u64) {
        return Err("encoded preview exceeds the 8MB compare guard".to_string());
    }

    Ok(CompareResult {
        encoded_base64: B64.encode(&encoded),
        encoded_size: encoded.len() as u64,
        diff_pct,
    })
}

// --- state -----------------------------------------------------------

pub fn state_get(root: &Path) -> ImgOptState {
    let path = module_dir(root).join("state.json");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn state_save(root: &Path, state: &ImgOptState) -> Result<(), String> {
    let dir = module_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("state.json"), json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    fn write_test_png(path: &Path, width: u32, height: u32) {
        let img = RgbImage::from_fn(width, height, |x, y| {
            Rgb([(x % 256) as u8, (y % 256) as u8, 128])
        });
        img.save(path).expect("failed to write fixture png");
    }

    // --- path guarding ---

    #[test]
    fn guarded_path_rejects_traversal_outside_root() {
        let dir = tempfile::tempdir().unwrap();
        let err = guarded_path(dir.path(), "../../etc/passwd").unwrap_err();
        assert!(err.contains("workspace root"));
    }

    #[test]
    fn guarded_path_accepts_a_real_file_inside_root() {
        let dir = tempfile::tempdir().unwrap();
        let full = guarded_path(dir.path(), "pics/hero.png").unwrap();
        assert!(full.starts_with(dir.path()));
    }

    // --- EXIF orientation ---

    fn build_fake_jpeg_with_orientation(orientation: u16) -> Vec<u8> {
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II");
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes()); // IFD0 right after this 8-byte header
        tiff.extend_from_slice(&1u16.to_le_bytes()); // 1 entry
        tiff.extend_from_slice(&0x0112u16.to_le_bytes()); // tag: Orientation
        tiff.extend_from_slice(&3u16.to_le_bytes()); // type: SHORT
        tiff.extend_from_slice(&1u32.to_le_bytes()); // count: 1
        let mut value_field = [0u8; 4];
        value_field[0..2].copy_from_slice(&orientation.to_le_bytes());
        tiff.extend_from_slice(&value_field);
        tiff.extend_from_slice(&0u32.to_le_bytes()); // next IFD offset

        let mut app1 = Vec::new();
        app1.extend_from_slice(b"Exif\0\0");
        app1.extend_from_slice(&tiff);
        let seg_len = (app1.len() + 2) as u16;

        let mut jpeg = Vec::new();
        jpeg.extend_from_slice(&[0xFF, 0xD8]);
        jpeg.extend_from_slice(&[0xFF, 0xE1]);
        jpeg.extend_from_slice(&seg_len.to_be_bytes());
        jpeg.extend_from_slice(&app1);
        jpeg.extend_from_slice(&[0xFF, 0xD9]);
        jpeg
    }

    #[test]
    fn exif_orientation_round_trips_common_values() {
        for o in [1u16, 2, 3, 4, 5, 6, 7, 8] {
            let jpeg = build_fake_jpeg_with_orientation(o);
            assert_eq!(read_jpeg_exif_orientation(&jpeg), Some(o));
        }
    }

    #[test]
    fn exif_orientation_none_for_non_jpeg() {
        assert_eq!(read_jpeg_exif_orientation(b"\x89PNG\r\n\x1a\n"), None);
    }

    #[test]
    fn exif_orientation_none_when_no_app1_segment() {
        let jpeg = [0xFFu8, 0xD8, 0xFF, 0xD9];
        assert_eq!(read_jpeg_exif_orientation(&jpeg), None);
    }

    #[test]
    fn apply_orientation_90_and_270_swap_dimensions() {
        let img = DynamicImage::ImageRgb8(RgbImage::new(4, 2));
        let rotated = apply_orientation(img.clone(), 6);
        assert_eq!((rotated.width(), rotated.height()), (2, 4));
        let rotated_other_way = apply_orientation(img, 8);
        assert_eq!((rotated_other_way.width(), rotated_other_way.height()), (2, 4));
    }

    #[test]
    fn apply_orientation_1_is_a_no_op_dimension_wise() {
        let img = DynamicImage::ImageRgb8(RgbImage::new(4, 2));
        let same = apply_orientation(img, 1);
        assert_eq!((same.width(), same.height()), (4, 2));
    }

    // --- scan ---

    #[test]
    fn scan_finds_images_and_reports_sibling_webp() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("pics")).unwrap();
        write_test_png(&dir.path().join("pics/hero.png"), 8, 8);

        let result = scan_with_limit(dir.path(), 100);
        assert_eq!(result.images.len(), 1);
        assert_eq!(result.images[0].path, "pics/hero.png");
        assert_eq!((result.images[0].width, result.images[0].height), (8, 8));
        assert!(!result.images[0].has_webp);
        assert!(!result.truncated);

        std::fs::write(dir.path().join("pics/hero.webp"), b"fake").unwrap();
        let result2 = scan_with_limit(dir.path(), 100);
        let hero = result2.images.iter().find(|i| i.path == "pics/hero.png").unwrap();
        assert!(hero.has_webp);
    }

    #[test]
    fn scan_ignores_non_image_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("readme.md"), b"hi").unwrap();
        let result = scan_with_limit(dir.path(), 100);
        assert!(result.images.is_empty());
    }

    #[test]
    fn scan_truncates_at_the_given_limit() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..3 {
            write_test_png(&dir.path().join(format!("img{i}.png")), 4, 4);
        }
        let result = scan_with_limit(dir.path(), 2);
        assert_eq!(result.images.len(), 2);
        assert!(result.truncated);
    }

    // --- estimate ---

    #[test]
    fn estimate_is_exact_for_small_images() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("small.png");
        write_test_png(&path, 32, 32);

        let est = estimate(dir.path(), "small.png", "webp", 80, false).unwrap();
        assert!(est.exact);
        assert!(est.estimated_size > 0);
    }

    #[test]
    fn estimate_downscales_and_flags_inexact_above_threshold() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.png");
        // 2200x2200 = 4.84MP, above the 4MP threshold; solid-ish gradient
        // keeps encode time low regardless of resolution.
        write_test_png(&path, 2200, 2200);

        let est = estimate(dir.path(), "big.png", "webp", 80, false).unwrap();
        assert!(!est.exact);
        assert!(est.estimated_size > 0);
    }

    #[test]
    fn estimate_rejects_paths_outside_root() {
        let dir = tempfile::tempdir().unwrap();
        let err = estimate(dir.path(), "../outside.png", "webp", 80, false).unwrap_err();
        assert!(err.contains("workspace root"));
    }

    // --- skip-when-larger / compare guard decision logic ---

    #[test]
    fn should_skip_as_larger_flags_encoded_ge_original() {
        assert!(should_skip_as_larger(500, 400));
        assert!(should_skip_as_larger(400, 400));
        assert!(!should_skip_as_larger(300, 400));
    }

    #[test]
    fn should_skip_as_larger_never_flags_when_original_size_unknown() {
        assert!(!should_skip_as_larger(999, 0));
    }

    #[test]
    fn exceeds_compare_guard_at_8mb_boundary() {
        assert!(!exceeds_compare_guard(8 * 1024 * 1024));
        assert!(exceeds_compare_guard(8 * 1024 * 1024 + 1));
    }

    // --- convert ---

    #[test]
    fn convert_one_writes_alongside_by_default() {
        let dir = tempfile::tempdir().unwrap();
        write_test_png(&dir.path().join("hero.png"), 16, 16);
        let request = ConvertRequest {
            files: vec!["hero.png".to_string()],
            format: "webp".to_string(),
            quality: 80,
            lossless: false,
            avif_speed: 6,
            output: OutputMode::Alongside,
        };
        let item = convert_one_sync(dir.path(), "hero.png", "webp", &request);
        assert_eq!(item.error, None);
        assert_eq!(item.skipped, None);
        assert_eq!(item.out_path.as_deref(), Some("hero.webp"));
        assert!(dir.path().join("hero.webp").is_file());
    }

    #[test]
    fn convert_one_mirrors_relative_subdirs_under_dir_output_mode() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("sub/nested")).unwrap();
        write_test_png(&dir.path().join("sub/nested/hero.png"), 16, 16);
        let request = ConvertRequest {
            files: vec!["sub/nested/hero.png".to_string()],
            format: "webp".to_string(),
            quality: 80,
            lossless: false,
            avif_speed: 6,
            output: OutputMode::Dir { dir: "out".to_string() },
        };
        let item = convert_one_sync(dir.path(), "sub/nested/hero.png", "webp", &request);
        assert_eq!(item.out_path.as_deref(), Some("out/sub/nested/hero.webp"));
        assert!(dir.path().join("out/sub/nested/hero.webp").is_file());
    }

    #[test]
    fn convert_one_reports_error_for_missing_source() {
        let dir = tempfile::tempdir().unwrap();
        let request = ConvertRequest {
            files: vec!["missing.png".to_string()],
            format: "webp".to_string(),
            quality: 80,
            lossless: false,
            avif_speed: 6,
            output: OutputMode::Alongside,
        };
        let item = convert_one_sync(dir.path(), "missing.png", "webp", &request);
        assert!(item.error.is_some());
        assert_eq!(item.out_path, None);
    }

    // --- compare ---

    #[test]
    fn compare_webp_round_trips_and_reports_a_small_diff() {
        let dir = tempfile::tempdir().unwrap();
        write_test_png(&dir.path().join("hero.png"), 32, 32);
        let result = compare(dir.path(), "hero.png", "webp", 90, 6).unwrap();
        assert!(result.encoded_size > 0);
        let decoded = B64.decode(&result.encoded_base64).unwrap();
        assert_eq!(decoded.len() as u64, result.encoded_size);
        assert!(result.diff_pct.is_some());
        assert!(result.diff_pct.unwrap() < 25.0);
    }

    #[test]
    fn compare_avif_has_no_diff_pct() {
        let dir = tempfile::tempdir().unwrap();
        write_test_png(&dir.path().join("hero.png"), 16, 16);
        let result = compare(dir.path(), "hero.png", "avif", 60, 10).unwrap();
        assert!(result.encoded_size > 0);
        assert_eq!(result.diff_pct, None);
    }

    // --- state ---

    #[test]
    fn state_roundtrips_through_disk() {
        let dir = tempfile::tempdir().unwrap();
        let state = ImgOptState {
            format: "avif".to_string(),
            quality: 55,
            lossless: false,
            avif_speed: 8,
            output: OutputMode::Dir { dir: "out".to_string() },
        };
        state_save(dir.path(), &state).unwrap();
        let loaded = state_get(dir.path());
        assert_eq!(loaded.format, "avif");
        assert_eq!(loaded.quality, 55);
        assert_eq!(loaded.avif_speed, 8);
    }

    #[test]
    fn state_get_defaults_when_absent() {
        let dir = tempfile::tempdir().unwrap();
        let loaded = state_get(dir.path());
        assert_eq!(loaded.format, "webp");
        assert_eq!(loaded.quality, 80);
    }
}
