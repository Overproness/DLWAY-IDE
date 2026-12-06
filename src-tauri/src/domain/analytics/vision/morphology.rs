//! Port of the web's `lib/vision/morphology.ts`: erode, dilate, open, close, gradient, top-hat and black-hat with
//! OpenCV's structuring elements; pixels outside the picture are ignored.

use rayon::prelude::*;

use super::{js_round, Raster};

/// `Kernel`: 1 where the element covers a pixel, row-major.
pub struct Kernel {
    pub rows: usize,
    pub cols: usize,
    pub data: Vec<u8>,
}

/// `structuringElement(shape, size)` (square), anchored at the centre.
pub fn structuring_element(shape: &str, size: usize) -> Kernel {
    let (rows, cols) = (size, size);
    let mut data = vec![0u8; rows * cols];
    let (r, c) = ((rows >> 1) as isize, (cols >> 1) as isize);
    match shape {
        "rect" => data.fill(1),
        "cross" => {
            for y in 0..rows as isize {
                for x in 0..cols as isize {
                    if y == r || x == c {
                        data[y as usize * cols + x as usize] = 1;
                    }
                }
            }
        }
        _ => {
            let inv_r2 = if r > 0 { 1.0 / (r * r) as f64 } else { 0.0 };
            for y in 0..rows as isize {
                let dy = y - r;
                let (mut from, mut to) = (0isize, 0isize);
                if dy.abs() <= r {
                    let dx = js_round(c as f64 * (((r * r - dy * dy) as f64) * inv_r2).sqrt()) as isize;
                    from = (c - dx).max(0);
                    to = (c + dx + 1).min(cols as isize);
                }
                for x in from..to {
                    data[y as usize * cols + x as usize] = 1;
                }
            }
        }
    }
    Kernel { rows, cols, data }
}

fn rank(image: &Raster, kernel: &Kernel, max: bool) -> Raster {
    let (w, h) = (image.width, image.height);
    let (ay, ax) = ((kernel.rows >> 1) as isize, (kernel.cols >> 1) as isize);
    let mut offsets = Vec::new();
    for ky in 0..kernel.rows {
        for kx in 0..kernel.cols {
            if kernel.data[ky * kernel.cols + kx] != 0 {
                offsets.push((ky as isize - ay, kx as isize - ax));
            }
        }
    }
    let mut out = vec![0u8; w * h];
    out.par_chunks_mut(w.max(1)).enumerate().for_each(|(y, row)| {
        for (x, cell) in row.iter_mut().enumerate() {
            let mut best: u8 = if max { 0 } else { 255 };
            for (dy, dx) in &offsets {
                let (yy, xx) = (y as isize + dy, x as isize + dx);
                if yy < 0 || yy >= h as isize || xx < 0 || xx >= w as isize {
                    continue;
                }
                let v = image.data[yy as usize * w + xx as usize];
                if if max { v > best } else { v < best } {
                    best = v;
                }
            }
            *cell = best;
        }
    });
    Raster { width: w, height: h, channels: 1, data: out }
}

fn repeat(image: &Raster, times: usize, step: impl Fn(&Raster) -> Raster) -> Raster {
    let mut current = image.clone();
    for _ in 0..times {
        current = step(&current);
    }
    current
}

fn subtract(a: &Raster, b: &Raster) -> Raster {
    Raster { data: a.data.iter().zip(&b.data).map(|(x, y)| x.saturating_sub(*y)).collect(), ..a.clone() }
}

/// `morphology(image, op, kernel, iterations)`.
pub fn morphology(image: &Raster, op: &str, kernel: &Kernel, iterations: usize) -> Result<Raster, String> {
    let erode = |p: &Raster| repeat(p, iterations, |q| rank(q, kernel, false));
    let dilate = |p: &Raster| repeat(p, iterations, |q| rank(q, kernel, true));
    Ok(match op {
        "erode" => erode(image),
        "dilate" => dilate(image),
        "open" => dilate(&erode(image)),
        "close" => erode(&dilate(image)),
        "gradient" => subtract(&dilate(image), &erode(image)),
        "tophat" => subtract(image, &dilate(&erode(image))),
        "blackhat" => subtract(&erode(&dilate(image)), image),
        _ => return Err(format!("There is no morphological operation \"{op}\".")),
    })
}
