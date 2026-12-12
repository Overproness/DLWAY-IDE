//! `call` for the modules of `lib/stats` beyond the spreadsheet functions: optimization, the non-parametric tests,
//! regression, GLMs, stepwise, survival, distribution fitting, forecasting, ARIMA and what-if.

use serde_json::{json, Map, Value};

use super::super::json::{flag_or, matrix, n, nm, num, num_or, numbers_of, nv, obj, on, opt_num, vec, Args};
use super::{arima, callbacks, fit, forecast, glm, nonparametric as np, optimize as opt, regression as reg, stepwise as sw, whatif as wi};

fn options(a: Args, i: usize) -> Map<String, Value> {
    a.get(i).and_then(Value::as_object).cloned().unwrap_or_default()
}

fn o_num(o: &Map<String, Value>, key: &str) -> Option<f64> {
    o.get(key).and_then(super::super::json::number_of)
}

fn o_str(o: &Map<String, Value>, key: &str) -> Option<String> {
    o.get(key).and_then(Value::as_str).map(str::to_string)
}

fn o_numbers(o: &Map<String, Value>, key: &str) -> Option<Vec<f64>> {
    o.get(key).and_then(numbers_of)
}

/// A list of numbers that may hold nulls (`null` means "no bound").
fn o_bounds(o: &Map<String, Value>, key: &str) -> Option<Vec<Option<f64>>> {
    o.get(key).and_then(Value::as_array).map(|list| list.iter().map(super::super::json::number_of).collect())
}

fn o_strings(o: &Map<String, Value>, key: &str) -> Option<Vec<String>> {
    o.get(key).and_then(Value::as_array).map(|list| list.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
}

fn text(a: Args, i: usize) -> Result<String, String> {
    a.get(i).and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("argument {} should be text", i + 1))
}

fn text_or(a: Args, i: usize, default: &str) -> String {
    a.get(i).and_then(Value::as_str).unwrap_or(default).to_string()
}

fn callback(a: Args<'_>, i: usize) -> Result<&str, String> {
    callbacks::name_of(a.get(i)).ok_or_else(|| format!("argument {} should name a function", i + 1))
}

fn unknown(name: &str) -> String {
    format!("no function named {name} in the golden callbacks")
}

fn search_result(r: &opt::SearchResult) -> Value {
    json!({ "x": nv(&r.x), "value": n(r.value), "iterations": r.iterations, "evaluations": r.evaluations, "converged": r.converged })
}

fn search_options<'a>(o: &Map<String, Value>, penalties: Vec<&'a dyn Fn(&[f64]) -> f64>) -> opt::SearchOptions<'a> {
    opt::SearchOptions {
        max_iterations: o_num(o, "maxIterations").map(|v| v as usize),
        tolerance: o_num(o, "tolerance"),
        lower: o_bounds(o, "lower"),
        upper: o_bounds(o, "upper"),
        penalties,
        step: o_num(o, "step"),
        seed: o_num(o, "seed"),
        population: o_num(o, "population").map(|v| v as usize),
    }
}

fn penalties_of(o: &Map<String, Value>) -> Result<Vec<fn(&[f64]) -> f64>, String> {
    let Some(list) = o.get("penalties").and_then(Value::as_array) else { return Ok(vec![]) };
    list.iter().map(|v| callbacks::name_of(Some(v)).and_then(callbacks::objective).ok_or_else(|| "a penalty should name a function".to_string())).collect()
}

fn ols_value(r: &reg::OlsResult) -> Value {
    json!({
        "names": r.names, "coefficients": nv(&r.coefficients), "standardErrors": nv(&r.standard_errors), "tStats": nv(&r.t_stats),
        "pValues": nv(&r.p_values), "ciLow": nv(&r.ci_low), "ciHigh": nv(&r.ci_high), "n": n(r.n), "p": n(r.p),
        "dfModel": n(r.df_model), "dfResidual": n(r.df_residual), "r2": n(r.r2), "adjustedR2": n(r.adjusted_r2),
        "standardError": n(r.standard_error), "f": n(r.f), "fP": n(r.f_p), "ssRegression": n(r.ss_regression),
        "ssResidual": n(r.ss_residual), "ssTotal": n(r.ss_total), "fitted": nv(&r.fitted), "residuals": nv(&r.residuals),
        "standardizedResiduals": nv(&r.standardized_residuals), "studentizedResiduals": nv(&r.studentized_residuals),
        "leverage": nv(&r.leverage), "cooksDistance": nv(&r.cooks_distance), "durbinWatson": n(r.durbin_watson),
        "vif": nv(&r.vif), "logLikelihood": n(r.log_likelihood), "aic": n(r.aic), "bic": n(r.bic), "hasIntercept": r.has_intercept,
    })
}

fn ets_value(f: &forecast::EtsFit) -> Value {
    let s = &f.settings;
    json!({
        "options": { "period": s.period, "trend": s.trend, "seasonal": s.seasonal },
        "alpha": n(s.alpha), "beta": n(s.beta), "gamma": n(s.gamma), "phi": n(s.phi),
        "fitted": nv(&f.fitted), "residuals": nv(&f.residuals), "sse": n(f.sse), "sigma": n(f.sigma), "aic": n(f.aic),
        "rmse": n(f.rmse), "mae": n(f.mae), "mape": n(f.mape), "mase": n(f.mase), "level": n(f.level), "slope": n(f.slope),
        "seasonIndices": nv(&f.season_indices),
    })
}

fn band(points: &[(f64, f64, f64)]) -> Value {
    Value::Array(points.iter().map(|(v, lo, hi)| json!({ "value": n(*v), "lower": n(*lo), "upper": n(*hi) })).collect())
}

fn ets_options(o: &Map<String, Value>) -> forecast::EtsOptions {
    forecast::EtsOptions {
        period: o_num(o, "period"),
        trend: o_str(o, "trend"),
        seasonal: o_str(o, "seasonal"),
        alpha: o_num(o, "alpha"),
        beta: o_num(o, "beta"),
        gamma: o_num(o, "gamma"),
        phi: o_num(o, "phi"),
    }
}

fn arima_value(f: &arima::ArimaFit) -> Value {
    json!({
        "p": f.p, "d": f.d, "q": f.q, "ar": nv(&f.ar), "ma": nv(&f.ma), "mean": n(f.mean), "sigma2": n(f.sigma2), "n": n(f.n),
        "logLikelihood": n(f.log_likelihood), "aic": n(f.aic), "bic": n(f.bic), "seasonalPeriod": f.seasonal_period,
        "seasonalDifferences": f.seasonal_differences,
        "fitted": Value::Array(f.fitted.iter().map(|v| on(*v)).collect()),
        "residuals": Value::Array(f.residuals.iter().map(|v| on(*v)).collect()),
    })
}

fn arima_options(o: &Map<String, Value>) -> arima::ArimaOptions {
    arima::ArimaOptions { seasonal_period: o_num(o, "seasonalPeriod"), seasonal_differences: o_num(o, "seasonalDifferences") }
}

fn order(a: Args, i: usize) -> Result<(usize, usize, usize), String> {
    let o = options(a, i);
    let part = |k: &str| o_num(&o, k).map(|v| v as usize).ok_or_else(|| format!("the order needs {k}"));
    Ok((part("p")?, part("d")?, part("q")?))
}

fn named_inputs(o: &Map<String, Value>) -> Vec<(String, f64)> {
    o.iter().filter_map(|(k, v)| super::super::json::number_of(v).map(|x| (k.clone(), x))).collect()
}

fn distribution(v: &Value) -> Result<wi::Distribution, String> {
    let o = v.as_object().ok_or("a distribution should be an object")?;
    let f = |k: &str| o_num(o, k).ok_or_else(|| format!("the distribution needs {k}"));
    Ok(match o.get("kind").and_then(Value::as_str) {
        Some("constant") => wi::Distribution::Constant(f("value")?),
        Some("uniform") => wi::Distribution::Uniform(f("min")?, f("max")?),
        Some("normal") => wi::Distribution::Normal(f("mean")?, f("sd")?),
        Some("lognormal") => wi::Distribution::Lognormal(f("mu")?, f("sigma")?),
        Some("triangular") => wi::Distribution::Triangular(f("min")?, f("mode")?, f("max")?),
        Some("discrete") => wi::Distribution::Discrete(o_numbers(o, "values").ok_or("a discrete distribution needs values")?, o_numbers(o, "weights")),
        _ => return Err("unknown kind of distribution".into()),
    })
}

fn goal_options(o: &Map<String, Value>) -> wi::GoalSeekOptions {
    wi::GoalSeekOptions { guess: o_num(o, "guess"), lower: o_num(o, "lower"), upper: o_num(o, "upper"), tolerance: o_num(o, "tolerance"), max_iterations: o_num(o, "maxIterations").map(|v| v as usize) }
}

fn goal_value(r: &wi::GoalSeek) -> Value {
    json!({ "x": n(r.x), "value": n(r.value), "converged": r.converged, "iterations": n(r.iterations) })
}

fn rank_value(t: &np::RankTest, extra: Vec<(&str, Option<Value>)>) -> Value {
    let mut fields = vec![("statistic", Some(n(t.statistic))), ("p", Some(n(t.p))), ("method", Some(json!(t.method))), ("z", t.z.map(n))];
    fields.extend(extra);
    obj(fields)
}

fn fit_value(f: &fit::DistributionFit) -> Value {
    let parameters: Map<String, Value> = f.parameters.iter().map(|(k, v)| (k.to_string(), n(*v))).collect();
    json!({ "distribution": f.distribution, "parameters": parameters, "logLikelihood": n(f.log_likelihood), "aic": n(f.aic), "bic": n(f.bic), "ksDistance": n(f.ks_distance), "ksP": n(f.ks_p), "n": n(f.n) })
}

fn backtest_value(b: &forecast::Backtest) -> Value {
    json!({ "rmse": n(b.rmse), "mae": n(b.mae), "mape": n(b.mape), "mase": n(b.mase), "actual": nv(&b.actual), "predicted": nv(&b.predicted) })
}

pub fn call(module: &str, name: &str, a: Args) -> Result<Value, String> {
    match (module, name) {
        // ---- optimize
        ("optimize", "solveLinearProgram") => {
            let o = options(a, 0);
            let constraints = o
                .get("constraints")
                .and_then(Value::as_array)
                .ok_or("the problem needs constraints")?
                .iter()
                .map(|c| {
                    let c = c.as_object().ok_or("a constraint should be an object")?;
                    Ok(opt::Constraint {
                        coefficients: o_numbers(c, "coefficients").ok_or("a constraint needs coefficients")?,
                        sense: opt::Sense::parse(c.get("sense").and_then(Value::as_str).unwrap_or("")).ok_or("a constraint needs a sense")?,
                        rhs: o_num(c, "rhs").ok_or("a constraint needs rhs")?,
                    })
                })
                .collect::<Result<Vec<_>, String>>()?;
            let problem = opt::LinearProgram {
                objective: o_numbers(&o, "objective").ok_or("the problem needs an objective")?,
                maximize: o.get("maximize").and_then(Value::as_bool),
                constraints,
                lower: o_bounds(&o, "lower"),
                upper: o_bounds(&o, "upper"),
                integer: o_numbers(&o, "integer").unwrap_or_default().iter().map(|v| *v as usize).collect(),
            };
            let s = opt::solve_linear_program(&problem)?;
            Ok(json!({
                "status": s.status, "objective": n(s.objective), "values": nv(&s.values), "slack": nv(&s.slack),
                "shadowPrices": nv(&s.shadow_prices), "reducedCosts": nv(&s.reduced_costs), "binding": s.binding, "iterations": s.iterations,
            }))
        }
        ("optimize", "nelderMead") | ("optimize", "bfgs") => {
            let f = callbacks::objective(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            let o = options(a, 2);
            let penalties = penalties_of(&o)?;
            let refs: Vec<&dyn Fn(&[f64]) -> f64> = penalties.iter().map(|p| p as &dyn Fn(&[f64]) -> f64).collect();
            let so = search_options(&o, refs);
            let start = vec(a, 1)?;
            Ok(search_result(&if name == "bfgs" { opt::bfgs(&f, &start, &so) } else { opt::nelder_mead(&f, &start, &so) }))
        }
        ("optimize", "differentialEvolution") => {
            let f = callbacks::objective(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            let o = options(a, 3);
            let penalties = penalties_of(&o)?;
            let refs: Vec<&dyn Fn(&[f64]) -> f64> = penalties.iter().map(|p| p as &dyn Fn(&[f64]) -> f64).collect();
            Ok(search_result(&opt::differential_evolution(&f, &vec(a, 1)?, &vec(a, 2)?, &search_options(&o, refs))))
        }

        // ---- nonparametric
        ("nonparametric", "ranks") => {
            let (ranks, ties) = np::ranks(&vec(a, 0)?);
            Ok(json!({ "ranks": nv(&ranks), "tieSizes": nv(&ties) }))
        }
        ("nonparametric", "mannWhitney") => {
            let (t, u1, u2) = np::mann_whitney(&vec(a, 0)?, &vec(a, 1)?, &text_or(a, 2, "auto"))?;
            Ok(rank_value(&t, vec![("u1", Some(n(u1))), ("u2", Some(n(u2)))]))
        }
        ("nonparametric", "wilcoxonSignedRank") => {
            let (t, plus, minus, count) = np::wilcoxon_signed_rank(&vec(a, 0)?, &text_or(a, 1, "auto"));
            Ok(rank_value(&t, vec![("wPlus", Some(n(plus))), ("wMinus", Some(n(minus))), ("n", Some(n(count)))]))
        }
        ("nonparametric", "kruskalWallis") => {
            let groups = matrix(a, 0)?;
            let (h, df, p) = np::kruskal_wallis(&groups);
            Ok(json!({ "h": n(h), "df": n(df), "p": n(p) }))
        }
        ("nonparametric", "ksTwoSample") => {
            let (d, p, method) = np::ks_two_sample(&vec(a, 0)?, &vec(a, 1)?);
            Ok(json!({ "d": n(d), "p": n(p), "method": method }))
        }
        ("nonparametric", "ksOneSample") => {
            let cdf = callbacks::scalar(callback(a, 1)?).ok_or_else(|| unknown(name))?;
            let (d, p) = np::ks_one_sample(&vec(a, 0)?, &cdf);
            Ok(json!({ "d": n(d), "p": n(p) }))
        }
        ("nonparametric", "shapiroWilk") => {
            let (w, p) = np::shapiro_wilk(&vec(a, 0)?)?;
            Ok(json!({ "w": n(w), "p": n(p) }))
        }
        ("nonparametric", "fisherExact") => {
            let t = matrix(a, 0)?;
            let f = np::fisher_exact([[t[0][0], t[0][1]], [t[1][0], t[1][1]]]);
            Ok(json!({ "p": n(f.p), "oddsRatio": n(f.odds_ratio), "pLess": n(f.p_less), "pGreater": n(f.p_greater) }))
        }
        ("nonparametric", "mcnemar") => {
            let (statistic, p) = np::mcnemar(num(a, 0)?, num(a, 1)?, flag_or(a, 2, false)?);
            Ok(json!({ "statistic": n(statistic), "p": n(p) }))
        }
        ("nonparametric", "proportionZTest") => {
            let second = match (opt_num(a, 3)?, opt_num(a, 4)?) {
                (Some(s), Some(m)) => Some((s, m)),
                _ => None,
            };
            let (z, p, estimate, difference) = np::proportion_z_test(num(a, 0)?, num(a, 1)?, opt_num(a, 2)?, second);
            Ok(obj(vec![("z", Some(n(z))), ("p", Some(n(p))), ("estimate", Some(n(estimate))), ("difference", difference.map(n))]))
        }
        ("nonparametric", "wilsonInterval") => {
            let (lo, hi) = np::wilson_interval(num(a, 0)?, num(a, 1)?, num_or(a, 2, 0.95)?);
            Ok(nv(&[lo, hi]))
        }
        ("nonparametric", "adjustPValues") => Ok(nv(&np::adjust_p_values(&vec(a, 0)?, &text(a, 1)?))),
        ("nonparametric", "sampleSizeTwoMeans") => Ok(n(np::sample_size_two_means(num(a, 0)?, num(a, 1)?, num_or(a, 2, 0.05)?, num_or(a, 3, 0.8)?))),
        ("nonparametric", "sampleSizeTwoProportions") => Ok(n(np::sample_size_two_proportions(num(a, 0)?, num(a, 1)?, num_or(a, 2, 0.05)?, num_or(a, 3, 0.8)?))),
        ("nonparametric", "minimumDetectableEffect") => Ok(n(np::minimum_detectable_effect(num(a, 0)?, num(a, 1)?, num_or(a, 2, 0.05)?, num_or(a, 3, 0.8)?))),
        ("nonparametric", "powerTwoMeans") => Ok(n(np::power_two_means(num(a, 0)?, num(a, 1)?, num(a, 2)?, num_or(a, 3, 0.05)?))),
        ("nonparametric", "bootstrapCI") => {
            let statistic = callbacks::objective(callback(a, 1)?).ok_or_else(|| unknown(name))?;
            let o = options(a, 2);
            let b = np::bootstrap_ci(
                &vec(a, 0)?,
                &statistic,
                o_num(&o, "resamples").unwrap_or(2000.0) as usize,
                o_num(&o, "confidence").unwrap_or(0.95),
                o_num(&o, "seed").unwrap_or(1.0),
                o_str(&o, "method").as_deref() == Some("basic"),
            );
            Ok(json!({ "estimate": n(b.estimate), "low": n(b.low), "high": n(b.high), "standardError": n(b.standard_error), "replicates": nv(&b.replicates) }))
        }

        // ---- regression
        ("regression", "ols") => {
            let o = options(a, 2);
            let r = reg::ols(&matrix(a, 0)?, &vec(a, 1)?, &reg::OlsOptions { intercept: o.get("intercept").and_then(Value::as_bool), names: o_strings(&o, "names"), confidence: o_num(&o, "confidence") })?;
            Ok(ols_value(&r))
        }
        ("regression", "varianceInflation") => Ok(nv(&reg::variance_inflation(&matrix(a, 0)?))),
        ("regression", "predictOls") => {
            let o = options(a, 0);
            Ok(nv(&reg::predict_ols(&o_numbers(&o, "coefficients").unwrap_or_default(), o.get("hasIntercept").and_then(Value::as_bool).unwrap_or(false), &matrix(a, 1)?)))
        }
        ("regression", "polynomialDesign") => Ok(nm(&reg::polynomial_design(&vec(a, 0)?, num(a, 1)? as usize))),
        ("regression", "ridge") => {
            let (intercept, coefficients) = reg::ridge(&matrix(a, 0)?, &vec(a, 1)?, num(a, 2)?);
            Ok(json!({ "intercept": n(intercept), "coefficients": nv(&coefficients) }))
        }
        ("regression", "elasticNet") => {
            let (intercept, coefficients, non_zero) = reg::elastic_net(&matrix(a, 0)?, &vec(a, 1)?, num(a, 2)?, num_or(a, 3, 1.0)?, num_or(a, 4, 2000.0)? as usize);
            Ok(json!({ "intercept": n(intercept), "coefficients": nv(&coefficients), "nonZero": n(non_zero) }))
        }
        ("regression", "logistic") => {
            let o = options(a, 2);
            let r = reg::logistic(&matrix(a, 0)?, &vec(a, 1)?, o_strings(&o, "names"), o_num(&o, "maxIterations").map(|v| v as usize))?;
            Ok(json!({
                "names": r.names, "coefficients": nv(&r.coefficients), "standardErrors": nv(&r.standard_errors), "zStats": nv(&r.z_stats),
                "pValues": nv(&r.p_values), "oddsRatios": nv(&r.odds_ratios), "oddsRatioLow": nv(&r.odds_ratio_low), "oddsRatioHigh": nv(&r.odds_ratio_high),
                "logLikelihood": n(r.log_likelihood), "nullLogLikelihood": n(r.null_log_likelihood), "pseudoR2": n(r.pseudo_r2), "aic": n(r.aic),
                "iterations": n(r.iterations), "converged": r.converged, "fitted": nv(&r.fitted), "n": n(r.n),
            }))
        }
        ("regression", "predictLogistic") => Ok(nv(&reg::predict_logistic(&o_numbers(&options(a, 0), "coefficients").unwrap_or_default(), &matrix(a, 1)?))),
        ("heteroscedasticity", "residualsOf") => Ok(nv(&reg::residuals_of(&matrix(a, 0)?, &vec(a, 1)?)?)),
        ("heteroscedasticity", "breuschPagan") | ("heteroscedasticity", "whiteTest") => {
            let (x, y) = (matrix(a, 0)?, vec(a, 1)?);
            let r = if name == "whiteTest" { reg::white_test(&x, &y)? } else { reg::breusch_pagan(&x, &y)? };
            Ok(json!({ "test": r.test, "statistic": n(r.statistic), "df": n(r.df), "p": n(r.p), "f": n(r.f), "fP": n(r.f_p) }))
        }

        // ---- glm
        ("glm", "glm") => {
            let o = options(a, 2);
            let options = glm::GlmOptions {
                family: o_str(&o, "family").unwrap_or_default(),
                link: o_str(&o, "link"),
                names: o_strings(&o, "names"),
                offset: o_numbers(&o, "offset"),
                weights: o_numbers(&o, "weights"),
                max_iterations: o_num(&o, "maxIterations").map(|v| v as usize),
                confidence: o_num(&o, "confidence"),
            };
            let r = glm::glm(&matrix(a, 0)?, &vec(a, 1)?, &options)?;
            Ok(json!({
                "family": r.family, "link": r.link, "names": r.names, "coefficients": nv(&r.coefficients), "standardErrors": nv(&r.standard_errors),
                "statistics": nv(&r.statistics), "statisticKind": r.statistic_kind, "pValues": nv(&r.p_values), "ciLow": nv(&r.ci_low), "ciHigh": nv(&r.ci_high),
                "n": n(r.n), "dfResidual": n(r.df_residual), "dfNull": n(r.df_null), "deviance": n(r.deviance), "nullDeviance": n(r.null_deviance),
                "dispersion": n(r.dispersion), "aic": on(r.aic), "logLikelihood": on(r.log_likelihood), "iterations": n(r.iterations), "converged": r.converged,
                "fitted": nv(&r.fitted), "linearPredictor": nv(&r.linear_predictor), "devianceResiduals": nv(&r.deviance_residuals),
                "pearsonResiduals": nv(&r.pearson_residuals), "pseudoR2": n(r.pseudo_r2), "modelP": n(r.model_p),
            }))
        }
        ("glm", "defaultLink") => Ok(json!(glm::default_link(&text(a, 0)?))),
        ("glm", "predictGlm") => {
            let o = options(a, 0);
            let offset = a.get(2).and_then(numbers_of);
            Ok(nv(&glm::predict_glm(&o_numbers(&o, "coefficients").unwrap_or_default(), &o_str(&o, "link").unwrap_or_default(), &matrix(a, 1)?, offset.as_deref())))
        }

        // ---- stepwise and survival
        ("stepwise", "stepwiseSelect") => {
            let names: Vec<String> = a.get(2).and_then(Value::as_array).map(|l| l.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
            let o = options(a, 3);
            let options = sw::StepwiseOptions {
                direction: o_str(&o, "direction"),
                criterion: o_str(&o, "criterion"),
                enter: o_num(&o, "enter"),
                leave: o_num(&o, "leave"),
                keep: o_numbers(&o, "keep").unwrap_or_default().iter().map(|v| *v as usize).collect(),
            };
            let (predictors, steps) = sw::stepwise_select(&matrix(a, 0)?, &vec(a, 1)?, &names, &options)?;
            let steps: Vec<Value> = steps
                .iter()
                .map(|s| json!({ "step": n(s.step), "action": s.action, "predictor": s.predictor, "name": s.name, "predictors": s.predictors, "aic": n(s.aic), "bic": n(s.bic), "adjustedR2": n(s.adjusted_r2), "p": on(s.p) }))
                .collect();
            Ok(json!({ "predictors": predictors, "steps": steps }))
        }
        ("stepwise", "recursiveElimination") => {
            let importance = callbacks::importance(callback(a, 1)?).ok_or_else(|| unknown(name))?;
            let (keep, eliminated, ranking) = sw::recursive_elimination(num(a, 0)? as usize, &importance, num(a, 2)?);
            Ok(json!({ "keep": keep, "eliminated": eliminated, "ranking": nv(&ranking) }))
        }
        ("survival", "kaplanMeier") => {
            let events: Vec<bool> = a.get(1).and_then(Value::as_array).ok_or("argument 2 should be a list of true or false")?.iter().map(|v| v.as_bool().unwrap_or(false)).collect();
            Ok(Value::Array(
                sw::kaplan_meier(&vec(a, 0)?, &events)
                    .iter()
                    .map(|p| json!({ "time": n(p.time), "atRisk": n(p.at_risk), "events": n(p.events), "censored": n(p.censored), "survival": n(p.survival), "standardError": n(p.standard_error), "lower": n(p.lower), "upper": n(p.upper) }))
                    .collect(),
            ))
        }
        ("survival", "medianSurvival") => {
            let curve: Vec<sw::SurvivalPoint> = a
                .first()
                .and_then(Value::as_array)
                .ok_or("argument 1 should be a curve")?
                .iter()
                .map(|p| {
                    let o = p.as_object().cloned().unwrap_or_default();
                    let f = |k: &str| o_num(&o, k).unwrap_or(f64::NAN);
                    sw::SurvivalPoint { time: f("time"), at_risk: f("atRisk"), events: f("events"), censored: f("censored"), survival: f("survival"), standard_error: f("standardError"), lower: f("lower"), upper: f("upper") }
                })
                .collect();
            Ok(on(sw::median_survival(&curve)))
        }
        ("survival", "lorenz") => {
            let (points, gini) = sw::lorenz(&vec(a, 0)?);
            Ok(json!({ "points": points.iter().map(|(p, s)| json!({ "population": n(*p), "share": n(*s) })).collect::<Vec<_>>(), "gini": n(gini) }))
        }

        // ---- fit
        ("fit", "distributionRefusal") => Ok(fit::refusal(&text(a, 0)?, &vec(a, 1)?).map_or(Value::Null, |r| json!(r))),
        ("fit", "fitDistribution") => Ok(fit_value(&fit::fit_distribution(&text(a, 0)?, &vec(a, 1)?))),
        ("fit", "fitDistributions") => {
            let names: Vec<String> = match a.get(1).and_then(Value::as_array) {
                Some(list) => list.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
                None => fit::DISTRIBUTIONS.iter().map(|d| d.to_string()).collect(),
            };
            let (fits, refused) = fit::fit_distributions(&vec(a, 0)?, &names);
            Ok(json!({ "fits": fits.iter().map(fit_value).collect::<Vec<_>>(), "refused": refused.iter().map(|(d, r)| json!({ "distribution": d, "reason": r })).collect::<Vec<_>>() }))
        }
        ("fit", "qqPoints") => {
            let params = a.get(2).and_then(Value::as_object).map(|o| o.iter().filter_map(|(k, v)| Some((fit::parameter_name(k)?, super::super::json::number_of(v)?))).collect());
            Ok(Value::Array(
                fit::qq_points(&vec(a, 0)?, &text(a, 1)?, params).iter().map(|q| json!({ "rank": n(q.rank), "probability": n(q.probability), "theoretical": n(q.theoretical), "sample": n(q.sample) })).collect(),
            ))
        }
        ("fit", "qqCorrelation") => {
            let points: Vec<fit::QqPoint> = a
                .first()
                .and_then(Value::as_array)
                .ok_or("argument 1 should be points")?
                .iter()
                .map(|p| {
                    let o = p.as_object().cloned().unwrap_or_default();
                    fit::QqPoint { rank: o_num(&o, "rank").unwrap_or(f64::NAN), probability: o_num(&o, "probability").unwrap_or(f64::NAN), theoretical: o_num(&o, "theoretical").unwrap_or(f64::NAN), sample: o_num(&o, "sample").unwrap_or(f64::NAN) }
                })
                .collect();
            Ok(n(fit::qq_correlation(&points)))
        }

        // ---- forecast
        ("forecast", "fitTrendline") => {
            let t = forecast::fit_trendline(&vec(a, 0)?, &vec(a, 1)?, &text(a, 2)?, num_or(a, 3, 2.0)?)?;
            Ok(json!({ "model": t.model, "degree": n(t.degree), "coefficients": nv(&t.coefficients), "r2": n(t.r2), "equation": t.equation }))
        }
        ("forecast", "movingAverage") => Ok(Value::Array(forecast::moving_average(&vec(a, 0)?, num(a, 1)?).iter().map(|v| on(*v)).collect())),
        ("forecast", "rmse") => Ok(n(forecast::rmse(&vec(a, 0)?, &vec(a, 1)?))),
        ("forecast", "mae") => Ok(n(forecast::mae(&vec(a, 0)?, &vec(a, 1)?))),
        ("forecast", "mape") => Ok(n(forecast::mape(&vec(a, 0)?, &vec(a, 1)?))),
        ("forecast", "smape") => Ok(n(forecast::smape(&vec(a, 0)?, &vec(a, 1)?))),
        ("forecast", "mase") => Ok(n(forecast::mase(&vec(a, 0)?, &vec(a, 1)?, &vec(a, 2)?, num_or(a, 3, 1.0)? as usize))),
        ("forecast", "autocorrelation") => Ok(n(forecast::autocorrelation(&vec(a, 0)?, num(a, 1)? as usize))),
        ("forecast", "detectSeasonality") => Ok(n(forecast::detect_seasonality(&vec(a, 0)?, opt_num(a, 1)?)?)),
        ("forecast", "fitEts") => Ok(ets_value(&forecast::fit_ets(&vec(a, 0)?, &ets_options(&options(a, 1)))?)),
        ("forecast", "$etsForecast") => {
            let f = forecast::fit_ets(&vec(a, 0)?, &ets_options(&options(a, 1)))?;
            Ok(band(&forecast::ets_forecast(&f, num(a, 2)? as usize, num_or(a, 3, 0.95)?)))
        }
        ("forecast", "forecastSheet") => {
            let o = options(a, 2);
            let period = match o.get("period") {
                Some(Value::String(_)) | None => None,
                Some(v) => super::super::json::number_of(v),
            };
            let (f, period, points) = forecast::forecast_sheet(&vec(a, 0)?, num(a, 1)? as usize, period, o_num(&o, "confidence"), o_str(&o, "trend"), o_str(&o, "seasonal"))?;
            Ok(json!({ "fit": ets_value(&f), "period": n(period), "points": band(&points) }))
        }
        ("forecast", "decompose") => {
            let d = forecast::decompose(&vec(a, 0)?, num(a, 1)? as usize, text_or(a, 2, "additive") == "multiplicative")?;
            Ok(json!({
                "trend": d.trend.iter().map(|v| on(*v)).collect::<Vec<_>>(), "seasonal": nv(&d.seasonal),
                "residual": d.residual.iter().map(|v| on(*v)).collect::<Vec<_>>(), "indices": nv(&d.indices),
            }))
        }
        ("forecast", "backtestHoldout") => {
            let f = callbacks::forecaster(callback(a, 2)?).ok_or_else(|| unknown(name))?;
            Ok(backtest_value(&forecast::backtest_holdout(&vec(a, 0)?, num(a, 1)? as usize, &f)))
        }
        ("forecast", "backtestRolling") => {
            let f = callbacks::forecaster(callback(a, 3)?).ok_or_else(|| unknown(name))?;
            Ok(backtest_value(&forecast::backtest_rolling(&vec(a, 0)?, num(a, 1)? as usize, num(a, 2)? as usize, &f, num_or(a, 4, 1.0)? as usize)))
        }

        // ---- arima
        ("arima", "kpss") => Ok(n(arima::kpss(&vec(a, 0)?))),
        ("arima", "chooseDifferences") => Ok(json!(arima::choose_differences(&vec(a, 0)?, num_or(a, 1, 2.0)? as usize))),
        ("arima", "fitArima") => {
            let (p, d, q) = order(a, 1)?;
            Ok(arima_value(&arima::fit_arima(&vec(a, 0)?, p, d, q, arima_options(&options(a, 2)))?))
        }
        ("arima", "$arimaForecast") => {
            let (p, d, q) = order(a, 1)?;
            let f = arima::fit_arima(&vec(a, 0)?, p, d, q, arima_options(&options(a, 2)))?;
            Ok(band(&arima::arima_forecast(&f, num(a, 3)? as usize, num_or(a, 4, 0.95)?)))
        }
        ("arima", "autoArima") => {
            let o = options(a, 1);
            let (best, tried) = arima::auto_arima(&vec(a, 0)?, arima_options(&o), o_num(&o, "maxP").unwrap_or(3.0) as usize, o_num(&o, "maxQ").unwrap_or(3.0) as usize, o_num(&o, "d").map(|v| v as usize))?;
            let tried: Vec<Value> = tried.iter().map(|((p, d, q), aic)| json!({ "order": { "p": p, "d": d, "q": q }, "aic": n(*aic) })).collect();
            Ok(json!({ "best": arima_value(&best), "tried": tried }))
        }

        // ---- what-if
        ("whatif", "goalSeek") => {
            let f = callbacks::scalar(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            Ok(goal_value(&wi::goal_seek(&f, num(a, 1)?, &goal_options(&options(a, 2)))))
        }
        ("whatif", "breakEven") => {
            let f = callbacks::scalar(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            Ok(goal_value(&wi::goal_seek(&f, 0.0, &goal_options(&options(a, 1)))))
        }
        ("whatif", "dataTable") => {
            let f = callbacks::scalar(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            Ok(Value::Array(wi::data_table(&f, &vec(a, 1)?).iter().map(|(x, r)| json!({ "input": n(*x), "result": n(*r) })).collect()))
        }
        ("whatif", "dataTable2") => {
            let f = callbacks::pair(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            Ok(nm(&wi::data_table2(&f, &vec(a, 1)?, &vec(a, 2)?)))
        }
        ("whatif", "scenarioSummary") => {
            let model = callbacks::model_outputs(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            let scenarios = a.get(1).and_then(Value::as_array).ok_or("argument 2 should be scenarios")?;
            Ok(Value::Array(
                scenarios
                    .iter()
                    .map(|s| {
                        let inputs = s.get("inputs").and_then(Value::as_object).cloned().unwrap_or_default();
                        let results: Map<String, Value> = model(&named_inputs(&inputs)).into_iter().map(|(k, v)| (k.to_string(), n(v))).collect();
                        json!({ "name": s.get("name").cloned().unwrap_or(Value::Null), "inputs": inputs, "results": results })
                    })
                    .collect(),
            ))
        }
        ("whatif", "monteCarlo") => {
            let model = callbacks::model(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            let inputs = options(a, 1).iter().map(|(k, v)| Ok((k.clone(), distribution(v)?))).collect::<Result<Vec<_>, String>>()?;
            let o = options(a, 2);
            let r = wi::monte_carlo(&model, &inputs, o_num(&o, "runs").unwrap_or(10_000.0) as usize, o_num(&o, "seed").unwrap_or(42.0), &o_numbers(&o, "thresholds").unwrap_or_default(), o_num(&o, "bins").unwrap_or(20.0) as usize);
            let key = |x: f64| forecast::js_string(x);
            let percentiles: Map<String, Value> = r.percentiles.iter().map(|(p, v)| (key(*p), n(*v))).collect();
            let above: Map<String, Value> = r.probability_above.iter().map(|(t, v)| (key(*t), n(*v))).collect();
            Ok(json!({
                "runs": n(r.runs), "mean": n(r.mean), "sd": n(r.sd), "min": n(r.min), "max": n(r.max), "percentiles": percentiles,
                "probabilityAbove": above, "histogram": r.histogram.iter().map(|(f, t, c)| json!({ "from": n(*f), "to": n(*t), "count": n(*c) })).collect::<Vec<_>>(),
                "results": nv(&r.results),
            }))
        }
        ("whatif", "tornado") => {
            let model = callbacks::model(callback(a, 0)?).ok_or_else(|| unknown(name))?;
            let bars = wi::tornado(&model, &named_inputs(&options(a, 1)), num_or(a, 2, 0.1)?);
            Ok(Value::Array(bars.iter().map(|b| json!({ "input": b.input, "base": n(b.base), "low": n(b.low), "high": n(b.high), "swing": n(b.swing) })).collect()))
        }

        _ => Err(format!("lib/stats/{module}.{name} is not ported")),
    }
}
