//! Port of the web's `lib/vision` operations that PrepFlow's picture steps run on every picture
//! (docs/native-port/17 step A5): the blurs, gradients, Canny, thresholds, morphology and contrast. Each is written step
//! for step as the web's (itself OpenCV's arithmetic), with JavaScript's number rules where they decide a pixel:
//! `Uint8ClampedArray` rounding, `Float32Array` storage, `Math.round`, `Math.fround` and V8's `Math.hypot`. Held to the
//! web's outputs by the golden test (`super::golden`), pixel for pixel.
//!
//! Not ported (cheap, or drawings): grey, colour mask, brightness and contrast, gamma, invert, texture codes, outlines and
//! Hough lines and circles. `apply_step` answers `None` for those and the page runs them.

pub mod filter;
pub mod histogram;
pub mod morphology;
pub mod threshold;

use serde_json::{json, Map, Value};

use super::json::Args;

/// `Raster`: one grey byte per pixel (channels 1) or RGBA (channels 4), row-major.
#[derive(Debug, Clone, PartialEq)]
pub struct Raster {
    pub width: usize,
    pub height: usize,
    pub channels: usize,
    pub data: Vec<u8>,
}

/// `FloatRaster`: a single-channel picture of `Float32Array` values.
pub struct FloatRaster {
    pub width: usize,
    pub height: usize,
    pub data: Vec<f32>,
}

/// Tables the page works out with `Math.exp` (whose last bit V8 and the platform's library may disagree on), sent along
/// so the result is the page's to the bit. Missing ones are worked out here (the golden test).
#[derive(Default, Clone)]
pub struct Tables {
    /// `gaussianKernel(size, sigma)` of a Gaussian blur, a sharpen or a Gaussian adaptive threshold.
    pub kernel: Option<Vec<f64>>,
    /// The bilateral filter's colour and space weights (`Float32Array` and `Math.fround` values).
    pub color: Option<Vec<f32>>,
    pub space: Option<Vec<f32>>,
}

// ---- JavaScript's number rules --------------------------------------------------------------------------------------

/// A number stored into a `Uint8ClampedArray` (ToUint8Clamp: NaN 0, clamped, ties to even).
pub fn clamped(x: f64) -> u8 {
    if x.is_nan() || x <= 0.0 {
        return 0;
    }
    if x >= 255.0 {
        return 255;
    }
    x.round_ties_even() as u8
}

/// `Math.round`: the nearest integer, ties towards +∞.
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// V8's `Math.hypot` of two numbers: scaled by the larger, Kahan-summed squares, then the square root.
pub fn hypot(a: f64, b: f64) -> f64 {
    if a.is_infinite() || b.is_infinite() {
        return f64::INFINITY;
    }
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    let (a, b) = (a.abs(), b.abs());
    let max = if b > a { b } else { a };
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0f64, 0.0f64);
    for v in [a, b] {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// `borderIndex`: the index to read for a position that may lie outside 0…n−1.
#[derive(Clone, Copy, PartialEq)]
pub enum Border {
    Reflect101,
    Replicate,
}

pub fn border_index(i: isize, n: usize, border: Border) -> usize {
    let n_i = n as isize;
    if i >= 0 && i < n_i {
        return i as usize;
    }
    if border == Border::Replicate {
        return if i < 0 { 0 } else { n - 1 };
    }
    if n == 1 {
        return 0;
    }
    let period = 2 * (n_i - 1);
    let mut m = ((i % period) + period) % period;
    if m >= n_i {
        m = period - m;
    }
    m as usize
}

/// `toGray`: OpenCV's integer weights.
pub fn to_gray(image: &Raster) -> Raster {
    if image.channels == 1 {
        return image.clone();
    }
    let n = image.width * image.height;
    let d = &image.data;
    let data = (0..n).map(|i| ((d[i * 4] as u32 * 9798 + d[i * 4 + 1] as u32 * 19235 + d[i * 4 + 2] as u32 * 3735 + 16384) >> 15) as u8).collect();
    Raster { width: image.width, height: image.height, channels: 1, data }
}

// ---- one step ---------------------------------------------------------------------------------------------------------

fn num(step: &Map<String, Value>, key: &str) -> Result<f64, String> {
    step.get(key).and_then(super::json::number_of).ok_or_else(|| format!("the step has no number \"{key}\""))
}

fn text<'a>(step: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    step.get(key).and_then(Value::as_str).ok_or_else(|| format!("the step has no \"{key}\""))
}

fn flag(step: &Map<String, Value>, key: &str) -> bool {
    step.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// The size of an odd window as the web checks it (`stepProblem`), or the web's message.
fn odd(n: f64, min: f64, what: &str) -> Result<usize, String> {
    if n.fract() != 0.0 || n < min || n % 2.0 == 0.0 {
        return Err(format!("{what} must be an odd whole number, {min} or more."));
    }
    Ok(n as usize)
}

fn kernel_of(tables: &Tables, size: usize, sigma: f64) -> Result<Vec<f64>, String> {
    match &tables.kernel {
        Some(k) if k.len() == size => Ok(k.clone()),
        Some(_) => Err("the Gaussian kernel sent does not fit the size".into()),
        None => filter::gaussian_kernel(size, sigma),
    }
}

fn gradient_picture(direction: &str, compute: impl Fn(&str) -> FloatRaster, gain: f64) -> Raster {
    if direction == "magnitude" {
        filter::abs_scaled(&filter::gradient_magnitude(&compute("x"), &compute("y")), gain)
    } else {
        filter::abs_scaled(&compute(direction), gain)
    }
}

/// `applyStep` for the ported operations; `None` for the others (the page runs them). Errors are the web's messages.
pub fn apply_step(image: &Raster, step: &Map<String, Value>, tables: &Tables) -> Result<Option<Raster>, String> {
    let op = text(step, "op")?;
    let out = match op {
        "gaussian_blur" => {
            let size = odd(num(step, "size")?, 1.0, "The blur size")?;
            let sigma = num(step, "sigma")?;
            if sigma < 0.0 {
                return Err("Sigma cannot be negative.".into());
            }
            filter::gaussian_blur(image, &kernel_of(tables, size, sigma)?, Border::Reflect101)
        }
        "box_blur" => filter::box_blur(image, odd(num(step, "size")?, 1.0, "The blur size")?, Border::Reflect101),
        "median_blur" => filter::median_blur(image, odd(num(step, "size")?, 3.0, "The median size")?),
        "unsharp" => {
            let size = odd(num(step, "size")?, 3.0, "The blur size")?;
            let sigma = num(step, "sigma")?;
            if sigma <= 0.0 {
                return Err("Sigma must be above 0.".into());
            }
            filter::unsharp_mask(image, &kernel_of(tables, size, sigma)?, num(step, "amount")?)
        }
        "bilateral" => {
            let diameter = odd(num(step, "diameter")?, 3.0, "The size")?;
            let (sigma_color, sigma_space) = (num(step, "sigmaColor")?, num(step, "sigmaSpace")?);
            if !(sigma_color > 0.0 && sigma_space > 0.0) {
                return Err("Both tolerances must be above 0.".into());
            }
            filter::bilateral_filter(image, diameter, sigma_color, sigma_space, tables)?
        }
        "sobel" => {
            let size = num(step, "size")?;
            if size != 3.0 && size != 5.0 {
                return Err("Sobel works with a kernel size of 3 or 5.".into());
            }
            let g = to_gray(image);
            gradient_picture(text(step, "direction")?, |d| filter::sobel(&g, d, size as usize), num(step, "gain")?)
        }
        "scharr" => {
            let g = to_gray(image);
            gradient_picture(text(step, "direction")?, |d| filter::scharr(&g, d), num(step, "gain")?)
        }
        "laplacian" => filter::abs_scaled(&filter::laplacian(&to_gray(image)), num(step, "gain")?),
        "canny" => {
            let auto = flag(step, "auto");
            let g = to_gray(image);
            let (low, high) = if auto { filter::auto_canny_thresholds(&g) } else { (num(step, "low")?, num(step, "high")?) };
            if !auto && !(low >= 0.0 && high >= low) {
                return Err("The high threshold must not be below the low one.".into());
            }
            filter::canny(&g, low, high, flag(step, "l2"))
        }
        "threshold" => {
            let g = to_gray(image);
            match text(step, "mode")? {
                mode @ ("otsu" | "otsu_inv") => threshold::threshold(&g, threshold::otsu(&g) as f64, if mode == "otsu" { "binary" } else { "binary_inv" }),
                mode => threshold::threshold(&g, num(step, "value")?, mode),
            }
        }
        "adaptive_threshold" => {
            let block = odd(num(step, "blockSize")?, 3.0, "The neighbourhood size")?;
            let method = text(step, "method")?;
            let kernel = if method == "mean" { None } else { Some(kernel_of(tables, block, 0.0)?) };
            threshold::adaptive(&to_gray(image), kernel.as_deref(), block, num(step, "c")?, flag(step, "invert"))
        }
        "morphology" => {
            let size = odd(num(step, "size")?, 1.0, "The size")?;
            let iterations = num(step, "iterations")?;
            if iterations.fract() != 0.0 || iterations < 1.0 {
                return Err("Repeat must be a whole number, 1 or more.".into());
            }
            let element = morphology::structuring_element(text(step, "shape")?, size);
            morphology::morphology(&to_gray(image), text(step, "kind")?, &element, iterations as usize)?
        }
        "equalize" => histogram::equalize(&to_gray(image)),
        "clahe" => {
            let (clip, tiles) = (num(step, "clipLimit")?, num(step, "tiles")?);
            if !(clip > 0.0 && tiles.fract() == 0.0 && tiles >= 1.0) {
                return Err("The limit must be above 0 and the tiles a whole number, 1 or more.".into());
            }
            histogram::clahe(&to_gray(image), clip, tiles as usize)
        }
        _ => return Ok(None),
    };
    Ok(Some(out))
}

fn raster_of(value: &Value) -> Result<Raster, String> {
    let bad = || "the picture should be { width, height, channels, data }".to_string();
    let o = value.as_object().ok_or_else(bad)?;
    let width = o.get("width").and_then(Value::as_u64).ok_or_else(bad)? as usize;
    let height = o.get("height").and_then(Value::as_u64).ok_or_else(bad)? as usize;
    let channels = o.get("channels").and_then(Value::as_u64).ok_or_else(bad)? as usize;
    let data: Vec<u8> = o.get("data").and_then(Value::as_array).ok_or_else(bad)?.iter().map(|v| v.as_u64().map(|x| x as u8)).collect::<Option<_>>().ok_or_else(bad)?;
    if data.len() != width * height * channels || !(channels == 1 || channels == 4) {
        return Err(bad());
    }
    Ok(Raster { width, height, channels, data })
}

/// Runs a ported function by the web's file under `lib/vision/` and its name (the golden test's cases).
pub fn call(file: &str, name: &str, a: Args) -> Result<Value, String> {
    match (file, name) {
        ("pipeline", "applyStep" | "$applyStep") => {
            let image = raster_of(a.first().ok_or("argument 1 should be a picture")?)?;
            let step = a.get(1).and_then(Value::as_object).ok_or("argument 2 should be a step")?;
            match apply_step(&image, step, &Tables::default())? {
                Some(r) => Ok(json!({ "width": r.width, "height": r.height, "channels": r.channels, "data": r.data })),
                None => Err(format!("lib/vision/pipeline.applyStep({}) is not ported", step.get("op").and_then(Value::as_str).unwrap_or("?"))),
            }
        }
        _ => Err(format!("lib/vision/{file}.{name} is not ported")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn javascript_number_rules() {
        assert_eq!([clamped(f64::NAN), clamped(-3.0), clamped(0.5), clamped(1.5), clamped(2.5), clamped(254.6), clamped(300.0)], [0, 0, 0, 2, 2, 255, 255]);
        assert_eq!([js_round(2.5), js_round(-2.5), js_round(0.49999999999999994), js_round(-0.4)], [3.0, -2.0, 0.0, -0.0]);
        assert_eq!(hypot(3.0, 4.0), 5.0);
        assert_eq!(hypot(0.0, -0.0), 0.0);
        assert_eq!([border_index(-1, 5, Border::Reflect101), border_index(5, 5, Border::Reflect101), border_index(-2, 5, Border::Replicate), border_index(-3, 1, Border::Reflect101)], [1, 3, 0, 0]);
    }
}
