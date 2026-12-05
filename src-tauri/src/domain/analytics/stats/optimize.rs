//! Optimization (port of the web's `lib/stats/optimize.ts`): the simplex method with Excel Solver's sensitivity
//! numbers, branch and bound, Nelder–Mead, BFGS and differential evolution. Deterministic: the random search takes a
//! seed (mulberry32, as the web's).

pub const EPS: f64 = 1e-9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sense {
    Le,
    Ge,
    Eq,
}

impl Sense {
    pub fn parse(text: &str) -> Option<Sense> {
        match text {
            "<=" => Some(Sense::Le),
            ">=" => Some(Sense::Ge),
            "=" => Some(Sense::Eq),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Constraint {
    pub coefficients: Vec<f64>,
    pub sense: Sense,
    pub rhs: f64,
}

#[derive(Debug, Clone, Default)]
pub struct LinearProgram {
    pub objective: Vec<f64>,
    /// None means maximize (the web's default).
    pub maximize: Option<bool>,
    pub constraints: Vec<Constraint>,
    pub lower: Option<Vec<Option<f64>>>,
    pub upper: Option<Vec<Option<f64>>>,
    pub integer: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LinearSolution {
    pub status: &'static str,
    pub objective: f64,
    pub values: Vec<f64>,
    pub slack: Vec<f64>,
    pub shadow_prices: Vec<f64>,
    pub reduced_costs: Vec<f64>,
    pub binding: Vec<bool>,
    pub iterations: usize,
}

fn failed(status: &'static str, iterations: usize) -> LinearSolution {
    LinearSolution { status, objective: f64::NAN, values: vec![], slack: vec![], shadow_prices: vec![], reduced_costs: vec![], binding: vec![], iterations }
}

struct Row {
    a: Vec<f64>,
    sense: Sense,
    b: f64,
}

fn simplex_standard(c: &[f64], rows: &[Row]) -> LinearSolution {
    let n = c.len();
    let m = rows.len();
    let norm: Vec<(Vec<f64>, Sense, f64, bool)> = rows
        .iter()
        .map(|r| {
            if r.b < 0.0 {
                let sense = match r.sense {
                    Sense::Le => Sense::Ge,
                    Sense::Ge => Sense::Le,
                    Sense::Eq => Sense::Eq,
                };
                (r.a.iter().map(|v| -v).collect(), sense, -r.b, true)
            } else {
                (r.a.clone(), r.sense, r.b, false)
            }
        })
        .collect();
    let slack_cols = norm.iter().filter(|r| r.1 != Sense::Eq).count();
    let artificial_cols = norm.iter().filter(|r| r.1 != Sense::Le).count();
    let total = n + slack_cols + artificial_cols;
    let mut t = vec![vec![0.0; total + 1]; m + 1];
    let mut basis: Vec<isize> = vec![-1; m];
    let mut s = n;
    let mut a = n + slack_cols;
    let mut artificial: Vec<usize> = Vec::new();
    let mut slack_of: Vec<isize> = vec![-1; m];
    for (i, (coefficients, sense, b, _)) in norm.iter().enumerate() {
        for (j, v) in coefficients.iter().enumerate() {
            t[i][j] = *v;
        }
        t[i][total] = *b;
        match sense {
            Sense::Le => {
                t[i][s] = 1.0;
                slack_of[i] = s as isize;
                basis[i] = s as isize;
                s += 1;
            }
            Sense::Ge => {
                t[i][s] = -1.0;
                slack_of[i] = s as isize;
                s += 1;
                t[i][a] = 1.0;
                artificial.push(a);
                basis[i] = a as isize;
                a += 1;
            }
            Sense::Eq => {
                t[i][a] = 1.0;
                artificial.push(a);
                basis[i] = a as isize;
                a += 1;
            }
        }
    }
    let is_artificial = |col: isize, artificial: &[usize]| col >= 0 && artificial.contains(&(col as usize));
    let mut iterations = 0usize;
    let pivot = |t: &mut Vec<Vec<f64>>, basis: &mut Vec<isize>, iterations: &mut usize, row: usize, col: usize| {
        let d = t[row][col];
        for j in 0..=total {
            t[row][j] /= d;
        }
        for i in 0..=m {
            if i == row {
                continue;
            }
            let f = t[i][col];
            if f.abs() < 1e-15 {
                continue;
            }
            for j in 0..=total {
                t[i][j] -= f * t[row][j];
            }
        }
        basis[row] = col as isize;
        *iterations += 1;
    };
    let run = |t: &mut Vec<Vec<f64>>, basis: &mut Vec<isize>, iterations: &mut usize, allowed: &dyn Fn(usize) -> bool| -> &'static str {
        for _ in 0..50_000 {
            let mut col: isize = -1;
            for j in 0..total {
                if allowed(j) && t[m][j] < -EPS {
                    col = j as isize;
                    break;
                }
            }
            if col < 0 {
                return "optimal";
            }
            let col = col as usize;
            let mut row: isize = -1;
            let mut best = f64::INFINITY;
            for i in 0..m {
                if t[i][col] > EPS {
                    let ratio = t[i][total] / t[i][col];
                    if ratio < best - 1e-12 || ((ratio - best).abs() <= 1e-12 && row >= 0 && basis[i] < basis[row as usize]) {
                        best = ratio;
                        row = i as isize;
                    }
                }
            }
            if row < 0 {
                return "unbounded";
            }
            pivot(t, basis, iterations, row as usize, col);
        }
        "iteration-limit"
    };

    if artificial_cols > 0 {
        for j in 0..=total {
            t[m][j] = 0.0;
        }
        for col in &artificial {
            t[m][*col] = 1.0;
        }
        for i in 0..m {
            if is_artificial(basis[i], &artificial) {
                for j in 0..=total {
                    t[m][j] -= t[i][j];
                }
            }
        }
        let status = run(&mut t, &mut basis, &mut iterations, &|_| true);
        if status != "optimal" || -t[m][total] > 1e-7 {
            return failed("infeasible", iterations);
        }
        for i in 0..m {
            if !is_artificial(basis[i], &artificial) {
                continue;
            }
            if let Some(col) = (0..n + slack_cols).find(|j| t[i][*j].abs() > 1e-9) {
                pivot(&mut t, &mut basis, &mut iterations, i, col);
            }
        }
    }
    for j in 0..=total {
        t[m][j] = 0.0;
    }
    for (j, v) in c.iter().enumerate() {
        t[m][j] = -v;
    }
    for i in 0..m {
        let col = basis[i];
        if col >= 0 && (col as usize) < total && t[m][col as usize].abs() > 1e-15 {
            let f = t[m][col as usize];
            for j in 0..=total {
                t[m][j] -= f * t[i][j];
            }
        }
    }
    let artificial_now = artificial.clone();
    let status = run(&mut t, &mut basis, &mut iterations, &|col| !artificial_now.contains(&col));
    if status != "optimal" {
        return failed(status, iterations);
    }
    let mut values = vec![0.0; n];
    for i in 0..m {
        if basis[i] >= 0 && (basis[i] as usize) < n {
            values[basis[i] as usize] = t[i][total];
        }
    }
    let slack: Vec<f64> = rows
        .iter()
        .map(|r| {
            let lhs = r.a.iter().enumerate().fold(0.0, |acc, (j, v)| acc + v * values[j]);
            match r.sense {
                Sense::Le => r.b - lhs,
                Sense::Ge => lhs - r.b,
                Sense::Eq => 0.0,
            }
        })
        .collect();
    let shadow_prices = norm
        .iter()
        .enumerate()
        .map(|(i, (_, sense, _, flipped))| {
            let price = if slack_of[i] >= 0 {
                let v = t[m][slack_of[i] as usize];
                if *sense == Sense::Le {
                    v
                } else {
                    -v
                }
            } else {
                0.0
            };
            if *flipped {
                -price
            } else {
                price
            }
        })
        .collect();
    let reduced_costs = (0..n).map(|j| if basis.contains(&(j as isize)) { 0.0 } else { -t[m][j] }).collect();
    let binding = slack.iter().map(|v| v.abs() < 1e-7).collect();
    LinearSolution { status: "optimal", objective: t[m][total], values, slack, shadow_prices, reduced_costs, binding, iterations }
}

/// Solves a linear program: bounds by shifting the variables, branch and bound for the integer ones.
pub fn solve_linear_program(problem: &LinearProgram) -> Result<LinearSolution, String> {
    let n = problem.objective.len();
    let sign = if problem.maximize == Some(false) { -1.0 } else { 1.0 };
    let lower: Vec<f64> = (0..n).map(|j| problem.lower.as_ref().and_then(|l| l.get(j).copied().flatten()).unwrap_or(0.0)).collect();
    let upper: Vec<f64> = (0..n).map(|j| problem.upper.as_ref().and_then(|u| u.get(j).copied().flatten()).unwrap_or(f64::INFINITY)).collect();
    if lower.iter().any(|l| !l.is_finite()) {
        return Err("A variable needs a finite lower bound.".into());
    }
    let solve = |lo: &[f64], up: &[f64]| -> LinearSolution {
        let c: Vec<f64> = problem.objective.iter().map(|v| sign * v).collect();
        let mut rows: Vec<Row> = problem
            .constraints
            .iter()
            .map(|k| Row { a: k.coefficients.clone(), sense: k.sense, b: k.rhs - k.coefficients.iter().enumerate().fold(0.0, |acc, (j, v)| acc + v * lo[j]) })
            .collect();
        for (j, u) in up.iter().enumerate() {
            if u.is_finite() {
                let mut a = vec![0.0; n];
                a[j] = 1.0;
                rows.push(Row { a, sense: Sense::Le, b: u - lo[j] });
            }
        }
        let sol = simplex_standard(&c, &rows);
        if sol.status != "optimal" {
            return sol;
        }
        let k = problem.constraints.len();
        LinearSolution {
            status: sol.status,
            objective: sign * (sol.objective + c.iter().enumerate().fold(0.0, |acc, (j, v)| acc + v * lo[j])),
            values: sol.values.iter().enumerate().map(|(j, y)| y + lo[j]).collect(),
            slack: sol.slack[..k].to_vec(),
            shadow_prices: sol.shadow_prices[..k].iter().map(|v| sign * v).collect(),
            reduced_costs: sol.reduced_costs.iter().map(|v| sign * v).collect(),
            binding: sol.binding[..k].to_vec(),
            iterations: sol.iterations,
        }
    };
    let integers = &problem.integer;
    if integers.is_empty() {
        return Ok(solve(&lower, &upper));
    }
    let mut best: Option<LinearSolution> = None;
    let mut nodes = 0usize;
    fn visit(
        lo: Vec<f64>,
        up: Vec<f64>,
        solve: &dyn Fn(&[f64], &[f64]) -> LinearSolution,
        integers: &[usize],
        sign: f64,
        best: &mut Option<LinearSolution>,
        nodes: &mut usize,
    ) {
        let visited = *nodes;
        *nodes += 1;
        if visited > 20_000 {
            return;
        }
        let sol = solve(&lo, &up);
        if sol.status != "optimal" {
            return;
        }
        if let Some(b) = best {
            if sign * sol.objective <= sign * b.objective + 1e-9 {
                return;
            }
        }
        let mut pick: isize = -1;
        let mut worst = 1e-6;
        for j in integers {
            let frac = (sol.values[*j] - js_round(sol.values[*j])).abs();
            if frac > worst {
                worst = frac;
                pick = *j as isize;
            }
        }
        if pick < 0 {
            let values = sol.values.iter().enumerate().map(|(j, v)| if integers.contains(&j) { js_round(*v) } else { *v }).collect();
            *best = Some(LinearSolution { values, ..sol });
            return;
        }
        let pick = pick as usize;
        let mut down = up.clone();
        down[pick] = sol.values[pick].floor();
        let mut above = lo.clone();
        above[pick] = sol.values[pick].ceil();
        visit(lo, down, solve, integers, sign, best, nodes);
        visit(above, up, solve, integers, sign, best, nodes);
    }
    visit(lower, upper, &solve, integers, sign, &mut best, &mut nodes);
    Ok(best.unwrap_or_else(|| failed("infeasible", 0)))
}

/// JavaScript's Math.round: halves go up.
pub fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// JavaScript's Math.hypot (V8: scaled by the largest value, compensated sum).
pub fn js_hypot(xs: &[f64]) -> f64 {
    let mut max = 0.0f64;
    for x in xs {
        let a = x.abs();
        if a.is_infinite() {
            return f64::INFINITY;
        }
        if a.is_nan() {
            return f64::NAN;
        }
        if a > max {
            max = a;
        }
    }
    if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0;
    let mut compensation = 0.0;
    for x in xs {
        let r = x.abs() / max;
        let summand = r * r - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

#[derive(Debug, Clone, PartialEq)]
pub struct SearchResult {
    pub x: Vec<f64>,
    pub value: f64,
    pub iterations: usize,
    pub evaluations: usize,
    pub converged: bool,
}

#[derive(Default)]
pub struct SearchOptions<'a> {
    pub max_iterations: Option<usize>,
    pub tolerance: Option<f64>,
    pub lower: Option<Vec<Option<f64>>>,
    pub upper: Option<Vec<Option<f64>>>,
    pub penalties: Vec<&'a dyn Fn(&[f64]) -> f64>,
    pub step: Option<f64>,
    pub seed: Option<f64>,
    pub population: Option<usize>,
}

fn bounded(x: &[f64], lower: Option<&Vec<Option<f64>>>, upper: Option<&Vec<Option<f64>>>) -> Vec<f64> {
    x.iter()
        .enumerate()
        .map(|(j, v)| {
            let lo = lower.and_then(|l| l.get(j).copied().flatten()).unwrap_or(f64::NEG_INFINITY);
            let hi = upper.and_then(|u| u.get(j).copied().flatten()).unwrap_or(f64::INFINITY);
            js_min(js_max(*v, lo), hi)
        })
        .collect()
}

/// Math.max / Math.min of two (NaN wins, as in JavaScript).
pub fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}
pub fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

fn penalised<'a>(f: &'a dyn Fn(&[f64]) -> f64, options: &'a SearchOptions<'a>) -> impl Fn(&[f64]) -> f64 + 'a {
    move |x: &[f64]| {
        let b = bounded(x, options.lower.as_ref(), options.upper.as_ref());
        if options.penalties.is_empty() {
            f(&b)
        } else {
            f(&b) + options.penalties.iter().fold(0.0, |acc, g| acc + 1e6 * js_max(0.0, g(&b)).powi(2))
        }
    }
}

/// Nelder–Mead downhill simplex.
pub fn nelder_mead(f: &dyn Fn(&[f64]) -> f64, start: &[f64], options: &SearchOptions) -> SearchResult {
    let g = penalised(f, options);
    let n = start.len();
    let tol = options.tolerance.unwrap_or(1e-10);
    let max_iter = options.max_iterations.unwrap_or(200 * n);
    let mut evaluations = 0usize;
    let mut eval_at = |x: &[f64]| {
        evaluations += 1;
        g(x)
    };
    let mut simplex: Vec<Vec<f64>> = vec![start.to_vec()];
    for j in 0..n {
        simplex.push(start.iter().enumerate().map(|(k, v)| if k == j { v + options.step.unwrap_or(if v.abs() > 1e-8 { 0.1 * v.abs() } else { 0.1 }) } else { *v }).collect());
    }
    let mut values: Vec<f64> = simplex.iter().map(|x| eval_at(x)).collect();
    let mut iterations = 0;
    let mut converged = false;
    while iterations < max_iter {
        let mut order: Vec<usize> = (0..values.len()).collect();
        order.sort_by(|a, b| values[*a].partial_cmp(&values[*b]).unwrap_or(std::cmp::Ordering::Equal));
        let s: Vec<Vec<f64>> = order.iter().map(|i| simplex[*i].clone()).collect();
        let v: Vec<f64> = order.iter().map(|i| values[*i]).collect();
        simplex = s;
        values = v;
        let spread = simplex[1..].iter().map(|p| js_hypot(&p.iter().enumerate().map(|(j, x)| x - simplex[0][j]).collect::<Vec<_>>())).fold(f64::NEG_INFINITY, js_max);
        if (values[n] - values[0]).abs() <= tol * (1.0 + values[0].abs()) && spread < 1e-8 * (1.0 + js_hypot(&simplex[0])) {
            converged = true;
            break;
        }
        let centroid: Vec<f64> = (0..simplex[0].len()).map(|j| simplex[..n].iter().fold(0.0, |acc, p| acc + p[j]) / n as f64).collect();
        let along = |t: f64, simplex: &Vec<Vec<f64>>| -> Vec<f64> { centroid.iter().enumerate().map(|(j, c)| c + t * (simplex[n][j] - c)).collect() };
        let reflected = along(-1.0, &simplex);
        let fr = eval_at(&reflected);
        if fr < values[0] {
            let expanded = along(-2.0, &simplex);
            let fe = eval_at(&expanded);
            if fe < fr {
                simplex[n] = expanded;
                values[n] = fe;
            } else {
                simplex[n] = reflected;
                values[n] = fr;
            }
        } else if fr < values[n - 1] {
            simplex[n] = reflected;
            values[n] = fr;
        } else {
            let contracted = if fr < values[n] { along(-0.5, &simplex) } else { along(0.5, &simplex) };
            let fc = eval_at(&contracted);
            if fc < js_min(fr, values[n]) {
                simplex[n] = contracted;
                values[n] = fc;
            } else {
                for i in 1..=n {
                    let shrunk: Vec<f64> = simplex[i].iter().enumerate().map(|(j, x)| simplex[0][j] + 0.5 * (x - simplex[0][j])).collect();
                    simplex[i] = shrunk;
                    values[i] = eval_at(&simplex[i]);
                }
            }
        }
        iterations += 1;
    }
    let smallest = values.iter().copied().fold(f64::INFINITY, js_min);
    let best_index = values.iter().position(|v| *v == smallest).unwrap_or(usize::MAX);
    let x = if best_index == usize::MAX { vec![] } else { bounded(&simplex[best_index], options.lower.as_ref(), options.upper.as_ref()) };
    SearchResult { value: f(&x), x, iterations, evaluations, converged }
}

/// BFGS with numerical gradients and a backtracking line search.
pub fn bfgs(f: &dyn Fn(&[f64]) -> f64, start: &[f64], options: &SearchOptions) -> SearchResult {
    let g = penalised(f, options);
    let n = start.len();
    let mut evaluations = 0usize;
    let mut value = |x: &[f64]| {
        evaluations += 1;
        g(x)
    };
    let gradient = |x: &[f64], value: &mut dyn FnMut(&[f64]) -> f64| -> Vec<f64> {
        (0..x.len())
            .map(|j| {
                let h = 1e-6 * f64::max(1.0, x[j].abs());
                let up: Vec<f64> = x.iter().enumerate().map(|(k, v)| if k == j { v + h } else { *v }).collect();
                let down: Vec<f64> = x.iter().enumerate().map(|(k, v)| if k == j { v - h } else { *v }).collect();
                (value(&up) - value(&down)) / (2.0 * h)
            })
            .collect()
    };
    let mut x = start.to_vec();
    let mut fx = value(&x);
    let mut grad = gradient(&x, &mut value);
    let mut h: Vec<Vec<f64>> = (0..n).map(|i| (0..n).map(|j| if i == j { 1.0 } else { 0.0 }).collect()).collect();
    let tol = options.tolerance.unwrap_or(1e-8);
    let mut iterations = 0;
    let mut converged = false;
    while iterations < options.max_iterations.unwrap_or(200) {
        if js_hypot(&grad) < tol {
            converged = true;
            break;
        }
        let dir: Vec<f64> = h.iter().map(|row| -row.iter().enumerate().fold(0.0, |acc, (j, v)| acc + v * grad[j])).collect();
        let mut step = 1.0;
        let mut next: Vec<f64> = x.iter().enumerate().map(|(j, v)| v + step * dir[j]).collect();
        let mut fnext = value(&next);
        let slope = grad.iter().enumerate().fold(0.0, |acc, (j, v)| acc + v * dir[j]);
        while (fnext > fx + 1e-4 * step * slope || fnext.is_nan()) && step > 1e-12 {
            step *= 0.5;
            next = x.iter().enumerate().map(|(j, v)| v + step * dir[j]).collect();
            fnext = value(&next);
        }
        if step <= 1e-12 {
            break;
        }
        let new_grad = gradient(&next, &mut value);
        let s: Vec<f64> = next.iter().enumerate().map(|(j, v)| v - x[j]).collect();
        let y: Vec<f64> = new_grad.iter().enumerate().map(|(j, v)| v - grad[j]).collect();
        let sy = s.iter().enumerate().fold(0.0, |acc, (j, v)| acc + v * y[j]);
        if sy > 1e-12 {
            let hy: Vec<f64> = h.iter().map(|row| row.iter().enumerate().fold(0.0, |acc, (j, v)| acc + v * y[j])).collect();
            let yhy = y.iter().enumerate().fold(0.0, |acc, (j, v)| acc + v * hy[j]);
            h = h
                .iter()
                .enumerate()
                .map(|(i, row)| row.iter().enumerate().map(|(j, v)| v + (sy + yhy) * s[i] * s[j] / (sy * sy) - (hy[i] * s[j] + s[i] * hy[j]) / sy).collect())
                .collect();
        }
        let improved = fx - fnext;
        x = next;
        fx = fnext;
        grad = new_grad;
        if improved.abs() < 1e-14 * (1.0 + fx.abs()) {
            converged = true;
            break;
        }
        iterations += 1;
    }
    let best = bounded(&x, options.lower.as_ref(), options.upper.as_ref());
    SearchResult { value: f(&best), x: best, iterations, evaluations, converged }
}

/// mulberry32, as the web's `seededRandom`.
pub struct SeededRandom(u32);

impl SeededRandom {
    /// `seed >>> 0`, as JavaScript makes a number unsigned.
    pub fn new(seed: f64) -> Self {
        SeededRandom(to_u32(seed))
    }
    pub fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        (t ^ (t >> 14)) as f64 / 4_294_967_296.0
    }
}

/// JavaScript's ToUint32.
pub fn to_u32(x: f64) -> u32 {
    if !x.is_finite() {
        return 0;
    }
    let t = x.trunc();
    let m = t.rem_euclid(4_294_967_296.0);
    m as u32
}

/// Differential evolution (bounds required).
pub fn differential_evolution(f: &dyn Fn(&[f64]) -> f64, lower: &[f64], upper: &[f64], options: &SearchOptions) -> SearchResult {
    let n = lower.len();
    let mut rand = SeededRandom::new(options.seed.unwrap_or(1.0));
    let size = options.population.unwrap_or(usize::max(20, 10 * n));
    let bounds = SearchOptions {
        max_iterations: options.max_iterations,
        tolerance: options.tolerance,
        lower: Some(lower.iter().map(|v| Some(*v)).collect()),
        upper: Some(upper.iter().map(|v| Some(*v)).collect()),
        penalties: options.penalties.clone(),
        step: None,
        seed: None,
        population: None,
    };
    let g = penalised(f, &bounds);
    let mut evaluations = 0usize;
    let mut eval_at = |x: &[f64]| {
        evaluations += 1;
        g(x)
    };
    let mut pop: Vec<Vec<f64>> = (0..size).map(|_| lower.iter().enumerate().map(|(j, l)| l + rand.next() * (upper[j] - l)).collect()).collect();
    let mut fit: Vec<f64> = pop.iter().map(|x| eval_at(x)).collect();
    let max_iter = options.max_iterations.unwrap_or(300);
    let mut iterations = 0;
    let mut converged = false;
    let pick = |rand: &mut SeededRandom| (rand.next() * size as f64).floor() as usize;
    while iterations < max_iter {
        for i in 0..size {
            let mut a = pick(&mut rand);
            while a == i {
                a = pick(&mut rand);
            }
            let mut b = pick(&mut rand);
            while b == i || b == a {
                b = pick(&mut rand);
            }
            let mut c = pick(&mut rand);
            while c == i || c == a || c == b {
                c = pick(&mut rand);
            }
            let jr = (rand.next() * n as f64).floor() as usize;
            let trial: Vec<f64> = pop[i]
                .iter()
                .enumerate()
                .map(|(j, v)| if rand.next() < 0.9 || j == jr { js_min(js_max(pop[a][j] + 0.7 * (pop[b][j] - pop[c][j]), lower[j]), upper[j]) } else { *v })
                .collect();
            let ft = eval_at(&trial);
            if ft <= fit[i] {
                pop[i] = trial;
                fit[i] = ft;
            }
        }
        let high = fit.iter().copied().fold(f64::NEG_INFINITY, js_max);
        let low = fit.iter().copied().fold(f64::INFINITY, js_min);
        if high - low < options.tolerance.unwrap_or(1e-10) {
            converged = true;
            break;
        }
        iterations += 1;
    }
    let low = fit.iter().copied().fold(f64::INFINITY, js_min);
    let best = fit.iter().position(|v| *v == low).unwrap_or(0);
    SearchResult { value: f(&pop[best]), x: pop[best].clone(), iterations, evaluations, converged }
}
