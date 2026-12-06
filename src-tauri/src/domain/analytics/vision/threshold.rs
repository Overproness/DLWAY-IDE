//! Port of the web's `lib/vision/threshold.ts`: fixed thresholds, Otsu's value and the adaptive threshold.

use super::filter::{box_blur, gaussian_blur};
use super::{Border, Raster};

/// `threshold` (binary, binary_inv, trunc, tozero, tozero_inv) with a maximum of 255.
pub fn threshold(image: &Raster, value: f64, mode: &str) -> Raster {
    let t = value.floor();
    let data = image
        .data
        .iter()
        .map(|v| {
            let above = *v as f64 > t;
            match mode {
                "binary_inv" => {
                    if above {
                        0
                    } else {
                        255
                    }
                }
                "trunc" => {
                    if above {
                        super::clamped(t)
                    } else {
                        *v
                    }
                }
                "tozero" => {
                    if above {
                        *v
                    } else {
                        0
                    }
                }
                "tozero_inv" => {
                    if above {
                        0
                    } else {
                        *v
                    }
                }
                _ => {
                    if above {
                        255
                    } else {
                        0
                    }
                }
            }
        })
        .collect();
    Raster { width: image.width, height: image.height, channels: 1, data }
}

/// `otsuThreshold`: the value with the largest between-class variance.
pub fn otsu(image: &Raster) -> usize {
    let mut hist = [0.0f64; 256];
    for v in &image.data {
        hist[*v as usize] += 1.0;
    }
    let total = image.data.len() as f64;
    let mut sum = 0.0;
    for (i, h) in hist.iter().enumerate() {
        sum += i as f64 * h;
    }
    let (mut sum_b, mut w_b, mut best, mut threshold) = (0.0f64, 0.0f64, -1.0f64, 0usize);
    for (t, h) in hist.iter().enumerate() {
        w_b += h;
        if w_b == 0.0 {
            continue;
        }
        let w_f = total - w_b;
        if w_f == 0.0 {
            break;
        }
        sum_b += t as f64 * h;
        let m_b = sum_b / w_b;
        let m_f = (sum - sum_b) / w_f;
        let between = w_b * w_f * (m_b - m_f) * (m_b - m_f);
        if between > best {
            best = between;
            threshold = t;
        }
    }
    threshold
}

/// `adaptiveThreshold`: each pixel against its neighbourhood's mean (`kernel` None) or Gaussian-weighted mean, minus `c`.
pub fn adaptive(image: &Raster, kernel: Option<&[f64]>, block: usize, c: f64, invert: bool) -> Raster {
    let mean = match kernel {
        None => box_blur(image, block, Border::Replicate),
        Some(k) => gaussian_blur(image, k, Border::Replicate),
    };
    let delta = if invert { c.floor() } else { c.ceil() };
    let data = image
        .data
        .iter()
        .zip(&mean.data)
        .map(|(v, m)| {
            let above = (*v as f64 - *m as f64) > -delta;
            if above != invert {
                255
            } else {
                0
            }
        })
        .collect();
    Raster { width: image.width, height: image.height, channels: 1, data }
}
