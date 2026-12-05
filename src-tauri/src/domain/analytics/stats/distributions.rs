//! Distributions as a spreadsheet's functions ask about them (port of the web's `lib/stats/distributions.ts`): density
//! or mass, cumulative probability and the inverse, with Excel's parameters.

use std::f64::consts::{LN_2, PI};

use super::special::{beta_i, gamma_p, gamma_q, invert_increasing, lchoose, lgamma, normal_cdf, normal_inv, normal_pdf};

pub fn normal_dist(x: f64, mean: f64, sd: f64, cumulative: bool) -> f64 {
    if cumulative {
        normal_cdf((x - mean) / sd)
    } else {
        normal_pdf((x - mean) / sd) / sd
    }
}

pub fn normal_inverse(p: f64, mean: f64, sd: f64) -> f64 {
    mean + sd * normal_inv(p)
}

pub fn t_cdf(t: f64, df: f64) -> f64 {
    if t == 0.0 {
        return 0.5;
    }
    let x = df / (df + t * t);
    let tail = 0.5 * beta_i(x, df / 2.0, 0.5);
    if t > 0.0 {
        1.0 - tail
    } else {
        tail
    }
}

pub fn t_pdf(t: f64, df: f64) -> f64 {
    (lgamma((df + 1.0) / 2.0) - lgamma(df / 2.0)).exp() / (df * PI).sqrt() * (1.0 + t * t / df).powf(-(df + 1.0) / 2.0)
}

pub fn t_two_tail(t: f64, df: f64) -> f64 {
    2.0 * t_cdf(-t.abs(), df)
}

pub fn t_right_tail(t: f64, df: f64) -> f64 {
    1.0 - t_cdf(t, df)
}

pub fn t_inverse(p: f64, df: f64) -> f64 {
    if p <= 0.0 || p >= 1.0 {
        return f64::NAN;
    }
    if p == 0.5 {
        return 0.0;
    }
    invert_increasing(|x| t_cdf(x, df), p, -10.0, 10.0)
}

/// The positive t that leaves `p` of the probability in both tails together.
pub fn t_inverse_two_tail(p: f64, df: f64) -> f64 {
    if p <= 0.0 || p > 1.0 {
        f64::NAN
    } else {
        -t_inverse(p / 2.0, df)
    }
}

pub fn chi_square_cdf(x: f64, df: f64) -> f64 {
    if x <= 0.0 {
        0.0
    } else {
        gamma_p(df / 2.0, x / 2.0)
    }
}

pub fn chi_square_right_tail(x: f64, df: f64) -> f64 {
    if x <= 0.0 {
        1.0
    } else {
        gamma_q(df / 2.0, x / 2.0)
    }
}

pub fn chi_square_pdf(x: f64, df: f64) -> f64 {
    if x < 0.0 {
        return 0.0;
    }
    if x == 0.0 {
        return if df == 2.0 {
            0.5
        } else if df < 2.0 {
            f64::INFINITY
        } else {
            0.0
        };
    }
    ((df / 2.0 - 1.0) * x.ln() - x / 2.0 - (df / 2.0) * LN_2 - lgamma(df / 2.0)).exp()
}

pub fn chi_square_inverse(p: f64, df: f64) -> f64 {
    if p <= 0.0 || p >= 1.0 {
        f64::NAN
    } else {
        invert_increasing(|x| chi_square_cdf(x, df), p, 0.0, f64::max(10.0, df * 4.0))
    }
}

pub fn chi_square_inverse_right_tail(p: f64, df: f64) -> f64 {
    chi_square_inverse(1.0 - p, df)
}

pub fn f_cdf(x: f64, d1: f64, d2: f64) -> f64 {
    if x <= 0.0 {
        0.0
    } else {
        beta_i(d1 * x / (d1 * x + d2), d1 / 2.0, d2 / 2.0)
    }
}

pub fn f_right_tail(x: f64, d1: f64, d2: f64) -> f64 {
    if x <= 0.0 {
        1.0
    } else {
        beta_i(d2 / (d2 + d1 * x), d2 / 2.0, d1 / 2.0)
    }
}

pub fn f_pdf(x: f64, d1: f64, d2: f64) -> f64 {
    if x < 0.0 {
        return 0.0;
    }
    if x == 0.0 {
        return if d1 == 2.0 {
            1.0
        } else if d1 < 2.0 {
            f64::INFINITY
        } else {
            0.0
        };
    }
    (0.5 * (d1 * (d1 * x).ln() + d2 * d2.ln() - (d1 + d2) * (d1 * x + d2).ln()) - x.ln() - (lgamma(d1 / 2.0) + lgamma(d2 / 2.0) - lgamma((d1 + d2) / 2.0))).exp()
}

pub fn f_inverse(p: f64, d1: f64, d2: f64) -> f64 {
    if p <= 0.0 || p >= 1.0 {
        f64::NAN
    } else {
        invert_increasing(|x| f_cdf(x, d1, d2), p, 0.0, 10.0)
    }
}

pub fn f_inverse_right_tail(p: f64, d1: f64, d2: f64) -> f64 {
    f_inverse(1.0 - p, d1, d2)
}

pub fn gamma_cdf(x: f64, alpha: f64, beta: f64) -> f64 {
    if x <= 0.0 {
        0.0
    } else {
        gamma_p(alpha, x / beta)
    }
}

pub fn gamma_pdf(x: f64, alpha: f64, beta: f64) -> f64 {
    if x < 0.0 {
        return 0.0;
    }
    if x == 0.0 {
        return if alpha == 1.0 {
            1.0 / beta
        } else if alpha < 1.0 {
            f64::INFINITY
        } else {
            0.0
        };
    }
    ((alpha - 1.0) * x.ln() - x / beta - alpha * beta.ln() - lgamma(alpha)).exp()
}

pub fn gamma_inverse(p: f64, alpha: f64, beta: f64) -> f64 {
    if p <= 0.0 || p >= 1.0 {
        f64::NAN
    } else {
        invert_increasing(|x| gamma_cdf(x, alpha, beta), p, 0.0, f64::max(10.0, alpha * beta * 4.0))
    }
}

pub fn exponential_cdf(x: f64, lambda: f64) -> f64 {
    if x < 0.0 {
        0.0
    } else {
        1.0 - (-lambda * x).exp()
    }
}

pub fn exponential_pdf(x: f64, lambda: f64) -> f64 {
    if x < 0.0 {
        0.0
    } else {
        lambda * (-lambda * x).exp()
    }
}

pub fn beta_cdf(x: f64, alpha: f64, beta: f64, a: f64, b: f64) -> f64 {
    beta_i((x - a) / (b - a), alpha, beta)
}

pub fn beta_pdf(x: f64, alpha: f64, beta: f64, a: f64, b: f64) -> f64 {
    let u = (x - a) / (b - a);
    if !(0.0..=1.0).contains(&u) {
        return 0.0;
    }
    ((alpha - 1.0) * u.ln() + (beta - 1.0) * (1.0 - u).ln() + lgamma(alpha + beta) - lgamma(alpha) - lgamma(beta)).exp() / (b - a)
}

pub fn beta_inverse(p: f64, alpha: f64, beta: f64, a: f64, b: f64) -> f64 {
    if p <= 0.0 || p >= 1.0 {
        f64::NAN
    } else {
        a + (b - a) * invert_increasing(|x| beta_i(x, alpha, beta), p, 0.0, 1.0)
    }
}

pub fn weibull_cdf(x: f64, alpha: f64, beta: f64) -> f64 {
    if x <= 0.0 {
        0.0
    } else {
        1.0 - (-(x / beta).powf(alpha)).exp()
    }
}

pub fn weibull_pdf(x: f64, alpha: f64, beta: f64) -> f64 {
    if x < 0.0 {
        0.0
    } else {
        alpha / beta * (x / beta).powf(alpha - 1.0) * (-(x / beta).powf(alpha)).exp()
    }
}

pub fn lognormal_cdf(x: f64, mean: f64, sd: f64) -> f64 {
    if x <= 0.0 {
        0.0
    } else {
        normal_cdf((x.ln() - mean) / sd)
    }
}

pub fn lognormal_pdf(x: f64, mean: f64, sd: f64) -> f64 {
    if x <= 0.0 {
        0.0
    } else {
        normal_pdf((x.ln() - mean) / sd) / (x * sd)
    }
}

pub fn lognormal_inverse(p: f64, mean: f64, sd: f64) -> f64 {
    (mean + sd * normal_inv(p)).exp()
}

pub fn binomial_pmf(k: f64, n: f64, p: f64) -> f64 {
    if k < 0.0 || k > n {
        return 0.0;
    }
    if p == 0.0 {
        return if k == 0.0 { 1.0 } else { 0.0 };
    }
    if p == 1.0 {
        return if k == n { 1.0 } else { 0.0 };
    }
    (lchoose(n, k) + k * p.ln() + (n - k) * (1.0 - p).ln()).exp()
}

pub fn binomial_cdf(k: f64, n: f64, p: f64) -> f64 {
    if k < 0.0 {
        return 0.0;
    }
    if k >= n {
        return 1.0;
    }
    beta_i(1.0 - p, n - k, k + 1.0)
}

/// BINOM.INV: the smallest k whose cumulative probability reaches `alpha`.
pub fn binomial_inverse(n: f64, p: f64, alpha: f64) -> f64 {
    let mut k = 0.0;
    while k <= n {
        if binomial_cdf(k, n, p) >= alpha {
            return k;
        }
        k += 1.0;
    }
    n
}

pub fn poisson_pmf(k: f64, lambda: f64) -> f64 {
    if k < 0.0 {
        0.0
    } else {
        (k * lambda.ln() - lambda - lgamma(k + 1.0)).exp()
    }
}

pub fn poisson_cdf(k: f64, lambda: f64) -> f64 {
    if k < 0.0 {
        0.0
    } else {
        gamma_q(k + 1.0, lambda)
    }
}

pub fn hypergeometric_pmf(k: f64, sample: f64, successes: f64, population: f64) -> f64 {
    if k < f64::max(0.0, sample - (population - successes)) || k > f64::min(sample, successes) {
        return 0.0;
    }
    (lchoose(successes, k) + lchoose(population - successes, sample - k) - lchoose(population, sample)).exp()
}

pub fn hypergeometric_cdf(k: f64, sample: f64, successes: f64, population: f64) -> f64 {
    let mut sum = 0.0;
    let mut i = f64::max(0.0, sample - (population - successes));
    let last = k.floor().min(sample).min(successes);
    while i <= last {
        sum += hypergeometric_pmf(i, sample, successes, population);
        i += 1.0;
    }
    f64::min(1.0, sum)
}

pub fn negative_binomial_pmf(failures: f64, successes: f64, p: f64) -> f64 {
    if failures < 0.0 {
        0.0
    } else {
        (lchoose(failures + successes - 1.0, failures) + successes * p.ln() + failures * (1.0 - p).ln()).exp()
    }
}

pub fn negative_binomial_cdf(failures: f64, successes: f64, p: f64) -> f64 {
    if failures < 0.0 {
        0.0
    } else {
        beta_i(p, successes, failures + 1.0)
    }
}

/// CONFIDENCE.NORM.
pub fn confidence_normal(alpha: f64, sd: f64, n: f64) -> f64 {
    -normal_inv(alpha / 2.0) * sd / n.sqrt()
}

/// CONFIDENCE.T.
pub fn confidence_t(alpha: f64, sd: f64, n: f64) -> f64 {
    t_inverse_two_tail(alpha, n - 1.0) * sd / n.sqrt()
}
