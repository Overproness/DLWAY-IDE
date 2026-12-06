//! Port of the web's `lib/vision/filter.ts` and `canny.ts`: box, Gaussian, median and bilateral blur, sharpening, Sobel,
//! Scharr and Laplacian gradients, and Canny edges. Rows run in parallel; each pixel's arithmetic is the web's, in its order.

use rayon::prelude::*;

use super::{border_index, clamped, hypot, js_round, Border, FloatRaster, Raster, Tables};

/// `convolveSeparable`: a row kernel then a column kernel, sums in f64, the result stored as f32.
pub fn convolve_separable(src: &[u8], width: usize, height: usize, kx: &[f64], ky: &[f64], border: Border) -> Vec<f32> {
    let (ax, ay) = ((kx.len() >> 1) as isize, (ky.len() >> 1) as isize);
    let x_index: Vec<Vec<usize>> = (0..kx.len()).map(|k| (0..width).map(|x| border_index(x as isize + k as isize - ax, width, border)).collect()).collect();
    let mut tmp = vec![0.0f64; width * height];
    tmp.par_chunks_mut(width.max(1)).enumerate().for_each(|(y, row_out)| {
        let row = y * width;
        for (x, cell) in row_out.iter_mut().enumerate() {
            let mut s = 0.0f64;
            for k in 0..kx.len() {
                s += kx[k] * src[row + x_index[k][x]] as f64;
            }
            *cell = s;
        }
    });
    let mut out = vec![0.0f32; width * height];
    out.par_chunks_mut(width.max(1)).enumerate().for_each(|(y, row_out)| {
        let rows: Vec<usize> = (0..ky.len()).map(|k| border_index(y as isize + k as isize - ay, height, border) * width).collect();
        for (x, cell) in row_out.iter_mut().enumerate() {
            let mut s = 0.0f64;
            for k in 0..ky.len() {
                s += ky[k] * tmp[rows[k] + x];
            }
            *cell = s as f32;
        }
    });
    out
}

/// `convolve2d` with a full kernel (rows × cols, row-major).
pub fn convolve2d(src: &[u8], width: usize, height: usize, kernel: &[f64], rows: usize, cols: usize, border: Border) -> Vec<f32> {
    let (ax, ay) = ((cols >> 1) as isize, (rows >> 1) as isize);
    let mut out = vec![0.0f32; width * height];
    out.par_chunks_mut(width.max(1)).enumerate().for_each(|(y, row_out)| {
        for (x, cell) in row_out.iter_mut().enumerate() {
            let mut s = 0.0f64;
            for ky in 0..rows {
                let yy = border_index(y as isize + ky as isize - ay, height, border);
                for kx in 0..cols {
                    s += kernel[ky * cols + kx] * src[yy * width + border_index(x as isize + kx as isize - ax, width, border)] as f64;
                }
            }
            *cell = s as f32;
        }
    });
    out
}

/// `clampByte`, stored into a `Uint8ClampedArray`.
fn clamp_byte(v: f64) -> u8 {
    if v < 0.0 {
        0
    } else if v > 255.0 {
        255
    } else {
        clamped(js_round(v))
    }
}

fn to_bytes(values: &[f32], width: usize, height: usize) -> Raster {
    Raster { width, height, channels: 1, data: values.iter().map(|v| clamp_byte(*v as f64)).collect() }
}

/// `gaussianKernel`: OpenCV's fixed tables up to 7 when sigma is not given, else sampled and normalised.
pub fn gaussian_kernel(size: usize, sigma: f64) -> Result<Vec<f64>, String> {
    if size < 1 || size % 2 == 0 {
        return Err("The blur size must be an odd number, 1 or more.".into());
    }
    if sigma <= 0.0 {
        match size {
            1 => return Ok(vec![1.0]),
            3 => return Ok(vec![0.25, 0.5, 0.25]),
            5 => return Ok(vec![0.0625, 0.25, 0.375, 0.25, 0.0625]),
            7 => return Ok(vec![0.03125, 0.109375, 0.21875, 0.28125, 0.21875, 0.109375, 0.03125]),
            _ => {}
        }
    }
    let s = if sigma > 0.0 { sigma } else { 0.3 * ((size as f64 - 1.0) * 0.5 - 1.0) + 0.8 };
    let c = (size as f64 - 1.0) / 2.0;
    let k: Vec<f64> = (0..size).map(|i| (-((i as f64 - c).powi(2)) / (2.0 * s * s)).exp()).collect();
    let sum = k.iter().fold(0.0, |a, b| a + b);
    Ok(k.iter().map(|v| v / sum).collect())
}

/// `perChannel`: a grey picture as it is; a colour one plane by plane, its alpha kept.
fn per_channel(image: &Raster, apply: impl Fn(&Raster) -> Raster) -> Raster {
    if image.channels == 1 {
        return apply(image);
    }
    let n = image.width * image.height;
    let mut out = vec![0u8; n * 4];
    for c in 0..3 {
        let plane = Raster { width: image.width, height: image.height, channels: 1, data: (0..n).map(|i| image.data[i * 4 + c]).collect() };
        let result = apply(&plane);
        for i in 0..n {
            out[i * 4 + c] = result.data[i];
        }
    }
    for i in 0..n {
        out[i * 4 + 3] = image.data[i * 4 + 3];
    }
    Raster { width: image.width, height: image.height, channels: 4, data: out }
}

/// `boxBlur` (cv2.blur).
pub fn box_blur(image: &Raster, size: usize, border: Border) -> Raster {
    let k = vec![1.0 / size as f64; size];
    per_channel(image, |p| to_bytes(&convolve_separable(&p.data, p.width, p.height, &k, &k, border), p.width, p.height))
}

/// `gaussianBlur` (cv2.GaussianBlur) with its kernel.
pub fn gaussian_blur(image: &Raster, kernel: &[f64], border: Border) -> Raster {
    per_channel(image, |p| to_bytes(&convolve_separable(&p.data, p.width, p.height, kernel, kernel, border), p.width, p.height))
}

/// `medianBlur` (cv2.medianBlur, edges repeated): the middle value of each size × size window, from a histogram that
/// slides along the row (the same value the web's sorted window gives).
pub fn median_blur(image: &Raster, size: usize) -> Raster {
    let half = (size >> 1) as isize;
    let target = (size * size) >> 1;
    per_channel(image, |p| {
        let (w, h) = (p.width, p.height);
        let mut out = vec![0u8; w * h];
        out.par_chunks_mut(w.max(1)).enumerate().for_each(|(y, row_out)| {
            let rows: Vec<usize> = (-half..=half).map(|dy| border_index(y as isize + dy, h, Border::Replicate) * w).collect();
            let column = |x: isize| border_index(x, w, Border::Replicate);
            let mut hist = [0usize; 256];
            for dx in -half..=half {
                let cx = column(dx);
                for r in &rows {
                    hist[p.data[r + cx] as usize] += 1;
                }
            }
            let (mut m, mut below) = (0usize, 0usize);
            while below + hist[m] <= target {
                below += hist[m];
                m += 1;
            }
            row_out[0] = m as u8;
            for x in 1..w as isize {
                let (gone, come) = (column(x - half - 1), column(x + half));
                for r in &rows {
                    let v = p.data[r + gone] as usize;
                    hist[v] -= 1;
                    if v < m {
                        below -= 1;
                    }
                    let v = p.data[r + come] as usize;
                    hist[v] += 1;
                    if v < m {
                        below += 1;
                    }
                }
                while below > target {
                    m -= 1;
                    below -= hist[m];
                }
                while below + hist[m] <= target {
                    below += hist[m];
                    m += 1;
                }
                row_out[x as usize] = m as u8;
            }
        });
        Raster { width: w, height: h, channels: 1, data: out }
    })
}

/// `sobel` (ksize 3 or 5) as real numbers.
pub fn sobel(image: &Raster, direction: &str, ksize: usize) -> FloatRaster {
    let (smooth, deriv): (&[f64], &[f64]) = if ksize == 5 { (&[1.0, 4.0, 6.0, 4.0, 1.0], &[-1.0, -2.0, 0.0, 2.0, 1.0]) } else { (&[1.0, 2.0, 1.0], &[-1.0, 0.0, 1.0]) };
    let (kx, ky) = if direction == "x" { (deriv, smooth) } else { (smooth, deriv) };
    FloatRaster { width: image.width, height: image.height, data: convolve_separable(&image.data, image.width, image.height, kx, ky, Border::Reflect101) }
}

/// `scharr`.
pub fn scharr(image: &Raster, direction: &str) -> FloatRaster {
    let (a, b): (&[f64], &[f64]) = (&[-1.0, 0.0, 1.0], &[3.0, 10.0, 3.0]);
    let (kx, ky) = if direction == "x" { (a, b) } else { (b, a) };
    FloatRaster { width: image.width, height: image.height, data: convolve_separable(&image.data, image.width, image.height, kx, ky, Border::Reflect101) }
}

/// `laplacian` (4-neighbour kernel).
pub fn laplacian(image: &Raster) -> FloatRaster {
    FloatRaster { width: image.width, height: image.height, data: convolve2d(&image.data, image.width, image.height, &[0.0, 1.0, 0.0, 1.0, -4.0, 1.0, 0.0, 1.0, 0.0], 3, 3, Border::Reflect101) }
}

/// `gradientMagnitude`: `Math.hypot`, stored as f32.
pub fn gradient_magnitude(dx: &FloatRaster, dy: &FloatRaster) -> FloatRaster {
    FloatRaster { width: dx.width, height: dx.height, data: dx.data.par_iter().zip(&dy.data).map(|(a, b)| hypot(*a as f64, *b as f64) as f32).collect() }
}

/// `absScaled` (applyStep's): |v| · gain into bytes.
pub fn abs_scaled(values: &FloatRaster, gain: f64) -> Raster {
    Raster { width: values.width, height: values.height, channels: 1, data: values.data.iter().map(|v| clamped((*v as f64).abs() * gain)).collect() }
}

/// `unsharpMask`: (1 + amount)·image − amount·blurred.
pub fn unsharp_mask(image: &Raster, kernel: &[f64], amount: f64) -> Raster {
    let blurred = gaussian_blur(image, kernel, Border::Reflect101);
    let data = image.data.iter().enumerate().map(|(i, v)| if image.channels == 4 && i % 4 == 3 { *v } else { clamp_byte((1.0 + amount) * *v as f64 - amount * blurred.data[i] as f64) }).collect();
    Raster { data, ..image.clone() }
}

/// `rint`: ties to the even integer (cv::cvRound).
fn rint(v: f64) -> f64 {
    let f = v.floor();
    let d = v - f;
    if d < 0.5 {
        f
    } else if d > 0.5 {
        f + 1.0
    } else if f % 2.0 == 0.0 {
        f
    } else {
        f + 1.0
    }
}

/// `bilateralFilter`, in single precision in the web's (OpenCV's) order.
pub fn bilateral_filter(image: &Raster, diameter: usize, sigma_color: f64, sigma_space: f64, tables: &Tables) -> Result<Raster, String> {
    let s_color = if sigma_color <= 0.0 { 1.0 } else { sigma_color };
    let s_space = if sigma_space <= 0.0 { 1.0 } else { sigma_space };
    let color_coeff = -0.5 / (s_color * s_color);
    let space_coeff = -0.5 / (s_space * s_space);
    let radius = (if diameter == 0 { rint(s_space * 1.5) } else { (diameter >> 1) as f64 }).max(1.0) as isize;
    let cn = if image.channels == 1 { 1 } else { 3 };
    let stride = image.channels;
    let color: Vec<f32> = match &tables.color {
        Some(c) if c.len() == 256 * cn => c.clone(),
        Some(_) => return Err("the colour weights sent do not fit the picture".into()),
        None => (0..256 * cn).map(|i| ((i * i) as f64 * color_coeff).exp() as f32).collect(),
    };
    let mut space_auto = Vec::new();
    let mut offsets = Vec::new();
    for i in -radius..=radius {
        for j in -radius..=radius {
            let r = ((i * i + j * j) as f64).sqrt();
            if r > radius as f64 {
                continue;
            }
            space_auto.push((r * r * space_coeff).exp() as f32);
            offsets.push((i, j));
        }
    }
    let space = match &tables.space {
        Some(s) if s.len() == offsets.len() => s.clone(),
        Some(_) => return Err("the space weights sent do not fit the size".into()),
        None => space_auto,
    };
    let (w, h) = (image.width, image.height);
    let pw = w + 2 * radius as usize;
    let ph = h + 2 * radius as usize;
    let mut padded = vec![0u8; pw * ph * stride];
    for y in -radius..h as isize + radius {
        let sy = border_index(y, h, Border::Reflect101);
        for x in -radius..w as isize + radius {
            let sx = border_index(x, w, Border::Reflect101);
            let to = (((y + radius) as usize) * pw + (x + radius) as usize) * stride;
            let from = (sy * w + sx) * stride;
            padded[to..to + stride].copy_from_slice(&image.data[from..from + stride]);
        }
    }
    let delta: Vec<isize> = offsets.iter().map(|(dy, dx)| (dy * pw as isize + dx) * stride as isize).collect();
    let mut out = vec![0u8; image.data.len()];
    out.par_chunks_mut((w * image.channels).max(1)).enumerate().for_each(|(y, row_out)| {
        for x in 0..w {
            let at = ((y + radius as usize) * pw + x + radius as usize) * stride;
            if cn == 1 {
                let v0 = padded[at] as i32;
                let (mut sum, mut wsum) = (0.0f32, 0.0f32);
                for (k, d) in delta.iter().enumerate() {
                    let v = padded[(at as isize + d) as usize] as i32;
                    let wt = space[k] * color[(v - v0).unsigned_abs() as usize];
                    sum += v as f32 * wt;
                    wsum += wt;
                }
                row_out[x] = clamped(rint((sum / wsum) as f64));
            } else {
                let (r0, g0, b0) = (padded[at] as i32, padded[at + 1] as i32, padded[at + 2] as i32);
                let (mut sr, mut sg, mut sb, mut wsum) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
                for (k, d) in delta.iter().enumerate() {
                    let p = (at as isize + d) as usize;
                    let (r, g, b) = (padded[p] as i32, padded[p + 1] as i32, padded[p + 2] as i32);
                    let wt = space[k] * color[((r - r0).abs() + (g - g0).abs() + (b - b0).abs()) as usize];
                    sr += r as f32 * wt;
                    sg += g as f32 * wt;
                    sb += b as f32 * wt;
                    wsum += wt;
                }
                let inv = 1.0f32 / wsum;
                let o = x * 4;
                row_out[o] = clamped(rint((sr * inv) as f64));
                row_out[o + 1] = clamped(rint((sg * inv) as f64));
                row_out[o + 2] = clamped(rint((sb * inv) as f64));
                row_out[o + 3] = image.data[(y * w + x) * 4 + 3];
            }
        }
    });
    Ok(Raster { data: out, ..image.clone() })
}

// ---- canny.ts --------------------------------------------------------------------------------------------------------

const SHIFT: i64 = 15;
const TG22: i64 = 13573;

/// `canny` (3 × 3 aperture): a 0 / 255 picture.
pub fn canny(image: &Raster, low: f64, high: f64, l2: bool) -> Raster {
    let (w, h) = (image.width, image.height);
    let (mut low, mut high) = (low, high);
    if low > high {
        std::mem::swap(&mut low, &mut high);
    }
    if l2 {
        low = low.min(32767.0);
        high = high.min(32767.0);
        if low > 0.0 {
            low *= low;
        }
        if high > 0.0 {
            high *= high;
        }
    }
    let (low_i, high_i) = (low.floor(), high.floor());
    let data = &image.data;
    let mut dx = vec![0i64; w * h];
    let mut dy = vec![0i64; w * h];
    dx.par_chunks_mut(w.max(1)).zip(dy.par_chunks_mut(w.max(1))).enumerate().for_each(|(y, (rx, ry))| {
        let up = border_index(y as isize - 1, h, Border::Replicate) * w;
        let mid = y * w;
        let down = border_index(y as isize + 1, h, Border::Replicate) * w;
        for x in 0..w {
            let l = border_index(x as isize - 1, w, Border::Replicate);
            let r = border_index(x as isize + 1, w, Border::Replicate);
            let v = |i: usize| data[i] as i64;
            let (a, b, c) = (v(up + l), v(up + x), v(up + r));
            let (d, f) = (v(mid + l), v(mid + r));
            let (g, hh, i) = (v(down + l), v(down + x), v(down + r));
            rx[x] = c + 2 * f + i - a - 2 * d - g;
            ry[x] = g + 2 * hh + i - a - 2 * b - c;
        }
    });
    let mag: Vec<i64> = dx.iter().zip(&dy).map(|(a, b)| if l2 { a * a + b * b } else { a.abs() + b.abs() }).collect();
    let at = |y: isize, x: isize| -> i64 { if y < 0 || y >= h as isize || x < 0 || x >= w as isize { 0 } else { mag[y as usize * w + x as usize] } };
    // 0 = candidate, 1 = not an edge, 2 = edge.
    let mut map = vec![1u8; w * h];
    let mut stack: Vec<usize> = Vec::new();
    for y in 0..h as isize {
        for x in 0..w as isize {
            let i = y as usize * w + x as usize;
            let m = mag[i];
            if m as f64 <= low_i {
                continue;
            }
            let (xs, ys) = (dx[i], dy[i]);
            let ax = xs.abs();
            let ay = ys.abs() << SHIFT;
            let tg22x = ax * TG22;
            let keep = if ay < tg22x {
                m > at(y, x - 1) && m >= at(y, x + 1)
            } else {
                let tg67x = tg22x + (ax << (SHIFT + 1));
                if ay > tg67x {
                    m > at(y - 1, x) && m >= at(y + 1, x)
                } else {
                    let s = if (xs ^ ys) < 0 { -1 } else { 1 };
                    m > at(y - 1, x - s) && m > at(y + 1, x + s)
                }
            };
            if !keep {
                continue;
            }
            if m as f64 > high_i {
                map[i] = 2;
                stack.push(i);
            } else {
                map[i] = 0;
            }
        }
    }
    while let Some(i) = stack.pop() {
        let (y, x) = ((i / w) as isize, (i % w) as isize);
        for ddy in -1..=1 {
            for ddx in -1..=1 {
                let (ny, nx) = (y + ddy, x + ddx);
                if ny < 0 || ny >= h as isize || nx < 0 || nx >= w as isize {
                    continue;
                }
                let j = ny as usize * w + nx as usize;
                if map[j] == 0 {
                    map[j] = 2;
                    stack.push(j);
                }
            }
        }
    }
    Raster { width: w, height: h, channels: 1, data: map.iter().map(|m| if *m == 2 { 255 } else { 0 }).collect() }
}

/// `autoCannyThresholds`: 0.66 and 1.33 times the median brightness.
pub fn auto_canny_thresholds(image: &Raster) -> (f64, f64) {
    let mut counts = [0usize; 256];
    for v in &image.data {
        counts[*v as usize] += 1;
    }
    let (mut seen, mut median) = (0usize, 0usize);
    for (v, c) in counts.iter().enumerate() {
        seen += c;
        if seen * 2 >= image.data.len() {
            median = v;
            break;
        }
    }
    (js_round(0.66 * median as f64).max(0.0), js_round(1.33 * median as f64).min(255.0))
}
