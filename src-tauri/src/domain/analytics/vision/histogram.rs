//! Port of the web's `lib/vision/histogram.ts` contrast steps: histogram equalisation and CLAHE, in single precision
//! where the web uses `Math.fround`.

use super::{border_index, clamped, Border, Raster};

/// `equalizeHistogram`: a picture of one brightness is returned unchanged.
pub fn equalize(image: &Raster) -> Raster {
    let mut hist = [0.0f64; 256];
    for v in &image.data {
        hist[*v as usize] += 1.0;
    }
    let total = image.data.len() as f64;
    let mut first = 0;
    while first < 256 && hist[first] == 0.0 {
        first += 1;
    }
    if first == 256 || hist[first] == total {
        return image.clone();
    }
    let scale = (255.0 / (total - hist[first])) as f32;
    let mut lut = [0u8; 256];
    let mut sum = 0.0f64;
    for i in first + 1..256 {
        sum += hist[i];
        lut[i] = clamped(((sum * scale as f64) as f32) as f64);
    }
    Raster { data: image.data.iter().map(|v| lut[*v as usize]).collect(), ..image.clone() }
}

/// `toByte`: ties to even, then 0…255.
fn to_byte(v: f64) -> u8 {
    let f = v.floor();
    let d = v - f;
    let r = if d < 0.5 {
        f
    } else if d > 0.5 {
        f + 1.0
    } else if f % 2.0 == 0.0 {
        f
    } else {
        f + 1.0
    };
    if r < 0.0 {
        0
    } else if r > 255.0 {
        255
    } else {
        r as u8
    }
}

/// `f` = `Math.fround`.
fn f(x: f64) -> f64 {
    x as f32 as f64
}

/// `clahe(image, clipLimit, tiles)`.
pub fn clahe(image: &Raster, clip_limit: f64, tiles: usize) -> Raster {
    let (width, height) = (image.width, image.height);
    let divides = width % tiles == 0 && height % tiles == 0;
    let pad_w = if divides { width } else { width + (tiles - width % tiles) };
    let pad_h = if divides { height } else { height + (tiles - height % tiles) };
    let mut src = vec![0u8; pad_w * pad_h];
    for y in 0..pad_h {
        let sy = border_index(y as isize, height, Border::Reflect101);
        for x in 0..pad_w {
            src[y * pad_w + x] = image.data[sy * width + border_index(x as isize, width, Border::Reflect101)];
        }
    }
    let (tile_w, tile_h) = (pad_w / tiles, pad_h / tiles);
    let tile_total = (tile_w * tile_h) as f64;
    let lut_scale = f(255.0 / tile_total);
    let limit = ((clip_limit * tile_total) / 256.0).trunc().max(1.0) as i64;
    let mut luts = vec![0u8; tiles * tiles * 256];
    let mut hist = [0i64; 256];
    for ty in 0..tiles {
        for tx in 0..tiles {
            hist.fill(0);
            for y in ty * tile_h..(ty + 1) * tile_h {
                for x in tx * tile_w..(tx + 1) * tile_w {
                    hist[src[y * pad_w + x] as usize] += 1;
                }
            }
            let mut clipped = 0i64;
            for h in hist.iter_mut() {
                if *h > limit {
                    clipped += *h - limit;
                    *h = limit;
                }
            }
            let batch = clipped / 256;
            let mut residual = clipped - batch * 256;
            for h in hist.iter_mut() {
                *h += batch;
            }
            if residual != 0 {
                let step = ((256 / residual) as usize).max(1);
                let mut i = 0;
                while i < 256 && residual > 0 {
                    hist[i] += 1;
                    i += step;
                    residual -= 1;
                }
            }
            let mut sum = 0i64;
            let base = (ty * tiles + tx) * 256;
            for i in 0..256 {
                sum += hist[i];
                luts[base + i] = to_byte(f(sum as f64 * lut_scale));
            }
        }
    }
    let inv_w = f(1.0 / tile_w as f64);
    let inv_h = f(1.0 / tile_h as f64);
    let last = tiles as i64 - 1;
    let mut x1 = vec![0usize; width];
    let mut x2 = vec![0usize; width];
    let mut xa = vec![0.0f64; width];
    let mut xa1 = vec![0.0f64; width];
    for x in 0..width {
        let txf = f(f(x as f64 * inv_w) - 0.5);
        let t1 = txf.floor();
        xa[x] = f(txf - t1);
        xa1[x] = f(1.0 - xa[x]);
        x1[x] = (t1 as i64).max(0) as usize * 256;
        x2[x] = (t1 as i64 + 1).min(last) as usize * 256;
    }
    let mut out = vec![0u8; width * height];
    for y in 0..height {
        let tyf = f(f(y as f64 * inv_h) - 0.5);
        let t1 = tyf.floor();
        let ya = f(tyf - t1);
        let ya1 = f(1.0 - ya);
        let row_a = (t1 as i64).max(0) as usize * tiles * 256;
        let row_b = (t1 as i64 + 1).min(last) as usize * tiles * 256;
        for x in 0..width {
            let v = image.data[y * width + x] as usize;
            let lut = |at: usize| luts[at] as f64;
            let a = f(f(lut(row_a + x1[x] + v) * xa1[x]) + f(lut(row_a + x2[x] + v) * xa[x]));
            let b = f(f(lut(row_b + x1[x] + v) * xa1[x]) + f(lut(row_b + x2[x] + v) * xa[x]));
            out[y * width + x] = to_byte(f(f(a * ya1) + f(b * ya)));
        }
    }
    Raster { data: out, ..image.clone() }
}
