//! Small dense linear algebra for the statistics code (port of the web's `lib/stats/linalg.ts` and `eigen.ts`):
//! matrices are rows; least squares by Householder QR.

pub type Matrix = Vec<Vec<f64>>;

pub fn transpose(a: &[Vec<f64>]) -> Matrix {
    if a.is_empty() {
        return Vec::new();
    }
    (0..a[0].len()).map(|j| a.iter().map(|row| row[j]).collect()).collect()
}

pub fn identity(n: usize) -> Matrix {
    (0..n).map(|i| (0..n).map(|j| if i == j { 1.0 } else { 0.0 }).collect()).collect()
}

pub fn multiply(a: &[Vec<f64>], b: &[Vec<f64>]) -> Matrix {
    let n = a.len();
    let m = b.first().map_or(0, |r| r.len());
    let k = b.len();
    let mut out = vec![vec![0.0; m]; n];
    for i in 0..n {
        for l in 0..k {
            let x = a[i][l];
            if x == 0.0 {
                continue;
            }
            for j in 0..m {
                out[i][j] += x * b[l][j];
            }
        }
    }
    out
}

pub fn multiply_vector(a: &[Vec<f64>], v: &[f64]) -> Vec<f64> {
    a.iter().map(|row| row.iter().enumerate().fold(0.0, |s, (j, x)| s + x * v[j])).collect()
}

#[derive(Debug, Clone)]
pub struct Qr {
    /// The upper-triangular factor, p × p.
    pub r: Matrix,
    /// Qᵀ applied to the right-hand side.
    pub qty: Vec<f64>,
    /// The diagonal of the hat matrix.
    pub leverage: Vec<f64>,
    pub rank_deficient: bool,
}

/// Householder QR of an n × p matrix (n ≥ p), applied to y.
pub fn qr_solve(x: &[Vec<f64>], y: &[f64]) -> Qr {
    let n = x.len();
    let p = x.first().map_or(0, |r| r.len());
    let mut a: Matrix = x.to_vec();
    let mut qty = y.to_vec();
    let mut vs: Vec<Vec<f64>> = Vec::with_capacity(p);
    let mut rank_deficient = false;
    for k in 0..p {
        let mut norm = 0.0;
        for row in a.iter().take(n).skip(k) {
            norm += row[k].powi(2);
        }
        norm = f64::sqrt(norm);
        let column = a.iter().fold(0.0, |s, row| s + row[k].powi(2));
        if norm < 1e-12 * f64::max(1.0, column.sqrt()) {
            rank_deficient = true;
        }
        let alpha = if a[k][k] > 0.0 { -norm } else { norm };
        let mut v = vec![0.0; n];
        for i in k..n {
            v[i] = a[i][k];
        }
        v[k] -= alpha;
        let vnorm2 = v.iter().fold(0.0, |s, t| s + t * t);
        vs.push(v.clone());
        if vnorm2 < 1e-300 {
            continue;
        }
        for j in k..p {
            let mut dot = 0.0;
            for i in k..n {
                dot += v[i] * a[i][j];
            }
            let f = 2.0 * dot / vnorm2;
            for i in k..n {
                a[i][j] -= f * v[i];
            }
        }
        let mut dot_y = 0.0;
        for i in k..n {
            dot_y += v[i] * qty[i];
        }
        let fy = 2.0 * dot_y / vnorm2;
        for i in k..n {
            qty[i] -= fy * v[i];
        }
    }
    let r: Matrix = (0..p).map(|i| (0..p).map(|j| if j >= i { a[i][j] } else { 0.0 }).collect()).collect();
    let mut leverage = vec![0.0; n];
    for j in 0..p {
        let mut e = vec![0.0; n];
        e[j] = 1.0;
        for k in (0..p).rev() {
            let v = &vs[k];
            let vnorm2 = v.iter().fold(0.0, |s, t| s + t * t);
            if vnorm2 < 1e-300 {
                continue;
            }
            let mut dot = 0.0;
            for i in k..n {
                dot += v[i] * e[i];
            }
            let f = 2.0 * dot / vnorm2;
            for i in k..n {
                e[i] -= f * v[i];
            }
        }
        for i in 0..n {
            leverage[i] += e[i].powi(2);
        }
    }
    Qr { r, qty, leverage, rank_deficient }
}

/// x with R x = b (R upper triangular).
pub fn back_substitute(r: &[Vec<f64>], b: &[f64]) -> Vec<f64> {
    let p = r.len();
    let mut x = vec![0.0; p];
    for i in (0..p).rev() {
        let mut s = b[i];
        for j in i + 1..p {
            s -= r[i][j] * x[j];
        }
        x[i] = s / r[i][i];
    }
    x
}

pub fn invert_upper(r: &[Vec<f64>]) -> Matrix {
    let p = r.len();
    let mut inv = identity(p);
    for c in 0..p {
        let column: Vec<f64> = inv.iter().map(|row| row[c]).collect();
        let col = back_substitute(r, &column);
        for i in 0..p {
            inv[i][c] = col[i];
        }
    }
    inv
}

/// (XᵀX)⁻¹ from the R of X's QR: R⁻¹ R⁻ᵀ.
pub fn xtx_inverse(r: &[Vec<f64>]) -> Matrix {
    let rinv = invert_upper(r);
    multiply(&rinv, &transpose(&rinv))
}

/// Solves A x = b for a symmetric positive-definite A (Cholesky); None when it is not.
pub fn cholesky_solve(a: &[Vec<f64>], b: &[f64]) -> Option<Vec<f64>> {
    let n = a.len();
    let mut l = vec![vec![0.0; n]; n];
    for i in 0..n {
        for j in 0..=i {
            let mut s = a[i][j];
            for k in 0..j {
                s -= l[i][k] * l[j][k];
            }
            if i == j {
                if s <= 1e-14 {
                    return None;
                }
                l[i][i] = s.sqrt();
            } else {
                l[i][j] = s / l[j][j];
            }
        }
    }
    let mut y = vec![0.0; n];
    for i in 0..n {
        let mut s = b[i];
        for k in 0..i {
            s -= l[i][k] * y[k];
        }
        y[i] = s / l[i][i];
    }
    let mut x = vec![0.0; n];
    for i in (0..n).rev() {
        let mut s = y[i];
        for k in i + 1..n {
            s -= l[k][i] * x[k];
        }
        x[i] = s / l[i][i];
    }
    Some(x)
}

/// The inverse by Gauss–Jordan with partial pivoting; None when singular.
pub fn invert(a: &[Vec<f64>]) -> Option<Matrix> {
    let n = a.len();
    let id = identity(n);
    let mut m: Matrix = a.iter().enumerate().map(|(i, row)| row.iter().chain(id[i].iter()).copied().collect()).collect();
    for c in 0..n {
        let mut pivot = c;
        for r in c + 1..n {
            if m[r][c].abs() > m[pivot][c].abs() {
                pivot = r;
            }
        }
        if m[pivot][c].abs() < 1e-13 {
            return None;
        }
        m.swap(c, pivot);
        let d = m[c][c];
        for j in 0..2 * n {
            m[c][j] /= d;
        }
        for r in 0..n {
            if r == c {
                continue;
            }
            let f = m[r][c];
            if f == 0.0 {
                continue;
            }
            for j in 0..2 * n {
                m[r][j] -= f * m[c][j];
            }
        }
    }
    Some(m.into_iter().map(|row| row[n..].to_vec()).collect())
}

/// Eigenvalues and eigenvectors of a symmetric matrix by cyclic Jacobi rotations, largest value first.
pub fn symmetric_eigen(matrix: &[Vec<f64>]) -> (Vec<Vec<f64>>, Vec<f64>) {
    let m = matrix.len();
    let mut a: Matrix = matrix.to_vec();
    let mut v = identity(m);
    for _ in 0..100 {
        let mut off = 0.0;
        for i in 0..m {
            for j in i + 1..m {
                off += a[i][j].powi(2);
            }
        }
        if off < 1e-24 {
            break;
        }
        for p in 0..m.saturating_sub(1) {
            for q in p + 1..m {
                if a[p][q].abs() < 1e-300 {
                    continue;
                }
                let theta = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
                let sign = if theta == 0.0 || theta.is_nan() { 1.0 } else { theta.signum() };
                let t = sign / (theta.abs() + (theta * theta + 1.0).sqrt());
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for row in a.iter_mut() {
                    let (akp, akq) = (row[p], row[q]);
                    row[p] = c * akp - s * akq;
                    row[q] = s * akp + c * akq;
                }
                for k in 0..m {
                    let (apk, aqk) = (a[p][k], a[q][k]);
                    a[p][k] = c * apk - s * aqk;
                    a[q][k] = s * apk + c * aqk;
                }
                for row in v.iter_mut() {
                    let (vkp, vkq) = (row[p], row[q]);
                    row[p] = c * vkp - s * vkq;
                    row[q] = s * vkp + c * vkq;
                }
            }
        }
    }
    let mut order: Vec<usize> = (0..m).collect();
    // JavaScript's sort is stable, as is this one.
    order.sort_by(|x, y| a[*y][*y].partial_cmp(&a[*x][*x]).unwrap_or(std::cmp::Ordering::Equal));
    let values = order.iter().map(|i| f64::max(0.0, a[*i][*i])).collect();
    let vectors = order.iter().map(|i| v.iter().map(|row| row[*i]).collect()).collect();
    (vectors, values)
}
