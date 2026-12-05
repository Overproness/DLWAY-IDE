//! Port of the web's `lib/stats` (docs/native-port/05 step 4): the same functions, the same numbers (held to the web's
//! outputs by the golden test, `super::golden`). `call` runs one by the web's module and function name, on the web's
//! JSON arguments, and gives the web's JSON result.

pub mod arima;
pub mod descriptive;
pub mod distributions;
pub mod fit;
pub mod forecast;
pub mod glm;
pub mod linalg;
pub mod nonparametric;
pub mod optimize;
pub mod regression;
pub mod special;
pub mod stepwise;
pub mod tests;
pub mod whatif;

mod callbacks;
mod more;

use serde_json::{json, Value};

use super::json::{cells, flag_or, matrix, n, nm, num, num_or, nv, obj, object, on, opt_num, vec, Args};
use descriptive as d;
use distributions as dist;
use linalg as la;
use special as sp;

fn pairs(args: Args, i: usize) -> Result<d::Pairs, String> {
    let o = object(args, i)?;
    Ok(d::Pairs { x: super::json::field_numbers(o, "x")?, y: super::json::field_numbers(o, "y")? })
}

fn t_result(r: &tests::TTestResult) -> Value {
    obj(vec![
        ("kind", Some(json!(r.kind))),
        ("n1", Some(n(r.n1))),
        ("n2", Some(n(r.n2))),
        ("mean1", Some(n(r.mean1))),
        ("mean2", Some(n(r.mean2))),
        ("variance1", Some(n(r.variance1))),
        ("variance2", Some(n(r.variance2))),
        ("t", Some(n(r.t))),
        ("df", Some(n(r.df))),
        ("pooledVariance", r.pooled_variance.map(n)),
        ("pearson", r.pearson.map(n)),
        ("pOneTail", Some(n(r.p_one_tail))),
        ("pTwoTail", Some(n(r.p_two_tail))),
        ("tCriticalOneTail", Some(n(r.t_critical_one_tail))),
        ("tCriticalTwoTail", Some(n(r.t_critical_two_tail))),
    ])
}

fn chi_result(r: &tests::ChiSquareResult) -> Value {
    obj(vec![
        ("chiSquare", Some(n(r.chi_square))),
        ("df", Some(n(r.df))),
        ("p", Some(n(r.p))),
        ("expected", Some(nm(&r.expected))),
        ("contributions", Some(nm(&r.contributions))),
        ("cramersV", r.cramers_v.map(n)),
    ])
}

fn cubes(args: Args, i: usize) -> Result<Vec<Vec<Vec<f64>>>, String> {
    let rows = args.get(i).and_then(Value::as_array).ok_or("argument should be rows of cells")?;
    rows.iter().map(|row| super::json::matrix_of(row).ok_or_else(|| "each row should hold lists of numbers".to_string())).collect()
}

/// Runs `lib/stats/<module>.ts`'s function `name` (without the `stats/` prefix).
pub fn call(module: &str, name: &str, a: Args) -> Result<Value, String> {
    let one = |f: fn(f64) -> f64| -> Result<Value, String> { Ok(n(f(num(a, 0)?))) };
    let two = |f: fn(f64, f64) -> f64| -> Result<Value, String> { Ok(n(f(num(a, 0)?, num(a, 1)?))) };
    let three = |f: fn(f64, f64, f64) -> f64| -> Result<Value, String> { Ok(n(f(num(a, 0)?, num(a, 1)?, num(a, 2)?))) };
    let four = |f: fn(f64, f64, f64, f64) -> f64| -> Result<Value, String> { Ok(n(f(num(a, 0)?, num(a, 1)?, num(a, 2)?, num(a, 3)?))) };
    let list = |f: fn(&[f64]) -> f64| -> Result<Value, String> { Ok(n(f(&vec(a, 0)?))) };
    let pair = |f: fn(&d::Pairs) -> f64| -> Result<Value, String> { Ok(n(f(&pairs(a, 0)?))) };
    match (module, name) {
        ("special", "lgamma") => one(sp::lgamma),
        ("special", "gamma") => one(sp::gamma),
        ("special", "lchoose") => two(sp::lchoose),
        ("special", "gammaP") => two(sp::gamma_p),
        ("special", "gammaQ") => two(sp::gamma_q),
        ("special", "betaI") => three(sp::beta_i),
        ("special", "erf") => one(sp::erf),
        ("special", "erfc") => one(sp::erfc),
        ("special", "normalCdf") => one(sp::normal_cdf),
        ("special", "normalPdf") => one(sp::normal_pdf),
        ("special", "normalInv") => one(sp::normal_inv),

        ("descriptive", "sum") => list(d::sum),
        ("descriptive", "mean") => list(d::mean),
        ("descriptive", "variance") => Ok(n(d::variance(&vec(a, 0)?, flag_or(a, 1, false)?))),
        ("descriptive", "stdev") => Ok(n(d::stdev(&vec(a, 0)?, flag_or(a, 1, false)?))),
        ("descriptive", "standardError") => list(d::standard_error),
        ("descriptive", "sortedCopy") => Ok(nv(&d::sorted_copy(&vec(a, 0)?))),
        ("descriptive", "percentileInc") => Ok(n(d::percentile_inc(&vec(a, 0)?, num(a, 1)?))),
        ("descriptive", "percentileExc") => Ok(n(d::percentile_exc(&vec(a, 0)?, num(a, 1)?))),
        ("descriptive", "quartileInc") => Ok(n(d::quartile_inc(&vec(a, 0)?, num(a, 1)?))),
        ("descriptive", "quartileExc") => Ok(n(d::quartile_exc(&vec(a, 0)?, num(a, 1)?))),
        ("descriptive", "kth") => Ok(n(d::kth(&vec(a, 0)?, num(a, 1)?, flag_or(a, 2, false)?))),
        ("descriptive", "percentRank") => Ok(n(d::percent_rank(&vec(a, 0)?, num(a, 1)?, flag_or(a, 2, false)?, num_or(a, 3, 3.0)?))),
        ("descriptive", "rankEq") => Ok(n(d::rank_eq(&vec(a, 0)?, num(a, 1)?, flag_or(a, 2, false)?))),
        ("descriptive", "rankAvg") => Ok(n(d::rank_avg(&vec(a, 0)?, num(a, 1)?, flag_or(a, 2, false)?))),
        ("descriptive", "geometricMean") => list(d::geometric_mean),
        ("descriptive", "harmonicMean") => list(d::harmonic_mean),
        ("descriptive", "trimmedMean") => Ok(n(d::trimmed_mean(&vec(a, 0)?, num(a, 1)?))),
        ("descriptive", "averageDeviation") => list(d::average_deviation),
        ("descriptive", "sumOfSquaredDeviations") => list(d::sum_of_squared_deviations),
        ("descriptive", "sumOfSquares") => list(d::sum_of_squares),
        ("descriptive", "skewness") => list(d::skewness),
        ("descriptive", "skewnessPopulation") => list(d::skewness_population),
        ("descriptive", "kurtosis") => list(d::kurtosis),
        ("descriptive", "modeFirst") => list(d::mode_first),
        ("descriptive", "pairsOf") => {
            let p = d::pairs_of(&cells(a, 0)?, &cells(a, 1)?);
            Ok(json!({ "x": nv(&p.x), "y": nv(&p.y) }))
        }
        ("descriptive", "covariance") => Ok(n(d::covariance(&pairs(a, 0)?, flag_or(a, 1, false)?))),
        ("descriptive", "pearson") => pair(d::pearson),
        ("descriptive", "rSquared") => pair(d::r_squared),
        ("descriptive", "slope") => pair(d::slope),
        ("descriptive", "intercept") => pair(d::intercept),
        ("descriptive", "standardErrorOfEstimate") => pair(d::standard_error_of_estimate),
        ("descriptive", "forecastLinear") => Ok(n(d::forecast_linear(num(a, 0)?, &pairs(a, 1)?))),
        ("descriptive", "standardize") => three(d::standardize),

        ("distributions", "normalDist") => Ok(n(dist::normal_dist(num(a, 0)?, num(a, 1)?, num(a, 2)?, flag_or(a, 3, false)?))),
        ("distributions", "normalInverse") => three(dist::normal_inverse),
        ("distributions", "tCdf") => two(dist::t_cdf),
        ("distributions", "tPdf") => two(dist::t_pdf),
        ("distributions", "tTwoTail") => two(dist::t_two_tail),
        ("distributions", "tRightTail") => two(dist::t_right_tail),
        ("distributions", "tInverse") => two(dist::t_inverse),
        ("distributions", "tInverseTwoTail") => two(dist::t_inverse_two_tail),
        ("distributions", "chiSquareCdf") => two(dist::chi_square_cdf),
        ("distributions", "chiSquareRightTail") => two(dist::chi_square_right_tail),
        ("distributions", "chiSquarePdf") => two(dist::chi_square_pdf),
        ("distributions", "chiSquareInverse") => two(dist::chi_square_inverse),
        ("distributions", "chiSquareInverseRightTail") => two(dist::chi_square_inverse_right_tail),
        ("distributions", "fCdf") => three(dist::f_cdf),
        ("distributions", "fRightTail") => three(dist::f_right_tail),
        ("distributions", "fPdf") => three(dist::f_pdf),
        ("distributions", "fInverse") => three(dist::f_inverse),
        ("distributions", "fInverseRightTail") => three(dist::f_inverse_right_tail),
        ("distributions", "gammaCdf") => three(dist::gamma_cdf),
        ("distributions", "gammaPdf") => three(dist::gamma_pdf),
        ("distributions", "gammaInverse") => three(dist::gamma_inverse),
        ("distributions", "exponentialCdf") => two(dist::exponential_cdf),
        ("distributions", "exponentialPdf") => two(dist::exponential_pdf),
        ("distributions", "betaCdf") => Ok(n(dist::beta_cdf(num(a, 0)?, num(a, 1)?, num(a, 2)?, num_or(a, 3, 0.0)?, num_or(a, 4, 1.0)?))),
        ("distributions", "betaPdf") => Ok(n(dist::beta_pdf(num(a, 0)?, num(a, 1)?, num(a, 2)?, num_or(a, 3, 0.0)?, num_or(a, 4, 1.0)?))),
        ("distributions", "betaInverse") => Ok(n(dist::beta_inverse(num(a, 0)?, num(a, 1)?, num(a, 2)?, num_or(a, 3, 0.0)?, num_or(a, 4, 1.0)?))),
        ("distributions", "weibullCdf") => three(dist::weibull_cdf),
        ("distributions", "weibullPdf") => three(dist::weibull_pdf),
        ("distributions", "lognormalCdf") => three(dist::lognormal_cdf),
        ("distributions", "lognormalPdf") => three(dist::lognormal_pdf),
        ("distributions", "lognormalInverse") => three(dist::lognormal_inverse),
        ("distributions", "binomialPmf") => three(dist::binomial_pmf),
        ("distributions", "binomialCdf") => three(dist::binomial_cdf),
        ("distributions", "binomialInverse") => three(dist::binomial_inverse),
        ("distributions", "poissonPmf") => two(dist::poisson_pmf),
        ("distributions", "poissonCdf") => two(dist::poisson_cdf),
        ("distributions", "hypergeometricPmf") => four(dist::hypergeometric_pmf),
        ("distributions", "hypergeometricCdf") => four(dist::hypergeometric_cdf),
        ("distributions", "negativeBinomialPmf") => three(dist::negative_binomial_pmf),
        ("distributions", "negativeBinomialCdf") => three(dist::negative_binomial_cdf),
        ("distributions", "confidenceNormal") => three(dist::confidence_normal),
        ("distributions", "confidenceT") => three(dist::confidence_t),

        ("linalg", "transpose") => Ok(nm(&la::transpose(&matrix(a, 0)?))),
        ("linalg", "identity") => Ok(nm(&la::identity(num(a, 0)? as usize))),
        ("linalg", "multiply") => Ok(nm(&la::multiply(&matrix(a, 0)?, &matrix(a, 1)?))),
        ("linalg", "multiplyVector") => Ok(nv(&la::multiply_vector(&matrix(a, 0)?, &vec(a, 1)?))),
        ("linalg", "qrSolve") => {
            let qr = la::qr_solve(&matrix(a, 0)?, &vec(a, 1)?);
            Ok(json!({ "r": nm(&qr.r), "qty": nv(&qr.qty), "leverage": nv(&qr.leverage), "rankDeficient": qr.rank_deficient }))
        }
        ("linalg", "backSubstitute") => Ok(nv(&la::back_substitute(&matrix(a, 0)?, &vec(a, 1)?))),
        ("linalg", "invertUpper") => Ok(nm(&la::invert_upper(&matrix(a, 0)?))),
        ("linalg", "xtxInverse") => Ok(nm(&la::xtx_inverse(&matrix(a, 0)?))),
        ("linalg", "choleskySolve") => Ok(la::cholesky_solve(&matrix(a, 0)?, &vec(a, 1)?).map_or(Value::Null, |x| nv(&x))),
        ("linalg", "invert") => Ok(la::invert(&matrix(a, 0)?).map_or(Value::Null, |m| nm(&m))),
        ("eigen", "symmetricEigen") => {
            let (vectors, values) = la::symmetric_eigen(&matrix(a, 0)?);
            Ok(json!({ "values": nv(&values), "vectors": nm(&vectors) }))
        }

        ("tests", "tTestUnequalVariance") => Ok(t_result(&tests::t_test_unequal_variance(&vec(a, 0)?, &vec(a, 1)?, num_or(a, 2, 0.05)?))),
        ("tests", "tTestEqualVariance") => Ok(t_result(&tests::t_test_equal_variance(&vec(a, 0)?, &vec(a, 1)?, num_or(a, 2, 0.05)?))),
        ("tests", "tTestPaired") => Ok(t_result(&tests::t_test_paired(&vec(a, 0)?, &vec(a, 1)?, num_or(a, 2, 0.05)?))),
        ("tests", "tTestOneSample") => Ok(t_result(&tests::t_test_one_sample(&vec(a, 0)?, num(a, 1)?, num_or(a, 2, 0.05)?))),
        ("tests", "zTestTwoSample") => {
            let r = tests::z_test_two_sample(&vec(a, 0)?, &vec(a, 1)?, num(a, 2)?, num(a, 3)?);
            Ok(json!({ "z": n(r.z), "pOneTail": n(r.p_one_tail), "pTwoTail": n(r.p_two_tail), "mean1": n(r.mean1), "mean2": n(r.mean2) }))
        }
        ("tests", "zTestOneSample") => Ok(n(tests::z_test_one_sample(&vec(a, 0)?, num(a, 1)?, opt_num(a, 2)?))),
        ("tests", "fTest") => {
            let r = tests::f_test(&vec(a, 0)?, &vec(a, 1)?);
            Ok(json!({ "f": n(r.f), "df1": n(r.df1), "df2": n(r.df2), "pOneTail": n(r.p_one_tail), "pTwoTail": n(r.p_two_tail), "variance1": n(r.variance1), "variance2": n(r.variance2) }))
        }
        ("tests", "anovaOneWay") => {
            let groups = a.first().and_then(Value::as_array).ok_or("argument 1 should be a list of groups")?;
            let groups: Vec<(String, Vec<f64>)> = groups
                .iter()
                .map(|g| Ok((g.get("name").and_then(Value::as_str).unwrap_or_default().to_string(), g.get("values").and_then(super::json::numbers_of).ok_or("a group needs values")?)))
                .collect::<Result<_, String>>()?;
            let r = tests::anova_one_way(&groups, num_or(a, 1, 0.05)?);
            let summary: Vec<Value> = r.groups.iter().map(|g| json!({ "name": g.name, "count": n(g.count), "sum": n(g.sum), "mean": n(g.mean), "variance": n(g.variance) })).collect();
            Ok(json!({
                "groups": summary, "ssBetween": n(r.ss_between), "ssWithin": n(r.ss_within), "ssTotal": n(r.ss_total),
                "dfBetween": n(r.df_between), "dfWithin": n(r.df_within), "msBetween": n(r.ms_between), "msWithin": n(r.ms_within),
                "f": n(r.f), "p": n(r.p), "fCritical": n(r.f_critical), "etaSquared": n(r.eta_squared),
            }))
        }
        ("tests", "anovaTwoWay") => Ok(Value::Array(
            tests::anova_two_way(&cubes(a, 0)?).iter().map(|r| json!({ "source": r.source, "ss": n(r.ss), "df": n(r.df), "ms": n(r.ms), "f": on(r.f), "p": on(r.p) })).collect(),
        )),
        ("tests", "chiSquareIndependence") => Ok(chi_result(&tests::chi_square_independence(&matrix(a, 0)?, flag_or(a, 1, false)?))),
        ("tests", "chiSquareGoodnessOfFit") => Ok(chi_result(&tests::chi_square_goodness_of_fit(&vec(a, 0)?, &vec(a, 1)?, num_or(a, 2, 0.0)?))),

        _ => more::call(module, name, a),
    }
}
