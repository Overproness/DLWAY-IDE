// Fit a distribution to a number column: which of the common families (normal, lognormal, exponential, gamma, Weibull, Poisson) the values most look like, or the points of a
// Q-Q plot against one of them. The mathematics is in lib/stats/fit.ts.

import { stateless, column, find, numbers, present, table, text } from "./analysisTools";
import { DISTRIBUTIONS, distributionRefusal, fitDistribution, fitDistributions, qqCorrelation, qqPoints, type DistributionName } from "../../../../stats/fit";

const NAMES = DISTRIBUTIONS.map((d) => d.value);
const LABEL = Object.fromEntries(DISTRIBUTIONS.map((d) => [d.value, d.label])) as Record<DistributionName, string>;

const describe = (params: Record<string, number>): string => Object.entries(params).map(([k, v]) => `${k} = ${Number(v.toPrecision(5))}`).join(", ");

stateless({
  id: "fit-distribution",
  name: "Fit Distribution",
  description: "Find which distribution (normal, lognormal, exponential, gamma, Weibull, Poisson) a number column looks like: each family is fitted by maximum likelihood and ranked by AIC, with the Kolmogorov–Smirnov distance, or draw the points of a Q-Q plot against one of them.",
  paramsSchema: {
    properties: {
      valueColumn: { type: "columns", label: "Column of numbers", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"], required: true },
      output: {
        type: "select",
        label: "Result",
        enum: ["ranking", "qq"],
        default: "ranking",
        options: [{ value: "ranking", label: "The families, best first", hint: "Parameters, log-likelihood, AIC, BIC and the Kolmogorov–Smirnov distance" }, { value: "qq", label: "Q-Q plot points", hint: "Each sorted value against the value the family has at the same share; chart them as a scatter" }],
      },
      distribution: { type: "select", label: "Family for the Q-Q plot", enum: ["best", ...NAMES], default: "best", options: [{ value: "best", label: "The best fit" }, ...DISTRIBUTIONS.map((d) => ({ value: d.value, label: d.label }))], visibleWhen: { field: "output", in: ["qq"] } },
    },
    required: ["valueColumn"],
  },
  validateParams: (p) => (!text(p.valueColumn) ? "Pick the column of numbers." : null),
  transform(df, p) {
    const x = present(numbers(find(df, text(p.valueColumn))));
    if (x.length < 3) throw new Error("The column needs at least 3 numbers.");
    const { fits, refused } = fitDistributions(x, NAMES);
    if (text(p.output, "ranking") === "qq") {
      const choice = text(p.distribution, "best");
      const family = choice === "best" ? fits[0]?.distribution : (choice as DistributionName);
      if (!family) throw new Error("None of the families fits these numbers.");
      const reason = distributionRefusal(family, x);
      if (reason) throw new Error(`${LABEL[family]} ${reason}.`);
      const fit = fitDistribution(family, x);
      const points = qqPoints(x, family, fit.parameters);
      return {
        df: table([column("rank", "int64", points.map((q) => q.rank)), column("probability", "float64", points.map((q) => q.probability)), column("theoretical", "float64", points.map((q) => q.theoretical)), column("sample", "float64", points.map((q) => q.sample))]),
        diagnostics: [`${LABEL[family]} Q-Q plot, correlation ${qqCorrelation(points).toFixed(4)} (1 is a straight line)`],
      };
    }
    const rows = [
      ...fits.map((f, i) => ({ rank: i + 1, distribution: LABEL[f.distribution], parameters: describe(f.parameters), ll: f.logLikelihood, aic: f.aic, bic: f.bic, d: f.ksDistance, ksP: f.ksP, note: i === 0 ? "Best fit by AIC" : "" })),
      ...refused.map((r) => ({ rank: null as number | null, distribution: LABEL[r.distribution], parameters: "", ll: null as number | null, aic: null as number | null, bic: null as number | null, d: null as number | null, ksP: null as number | null, note: `Not tried: ${r.reason}` })),
    ];
    return {
      df: table([
        column("rank", "int64", rows.map((r) => r.rank)),
        column("distribution", "string", rows.map((r) => r.distribution)),
        column("parameters", "string", rows.map((r) => r.parameters)),
        column("log_likelihood", "float64", rows.map((r) => r.ll)),
        column("aic", "float64", rows.map((r) => r.aic)),
        column("bic", "float64", rows.map((r) => r.bic)),
        column("ks_distance", "float64", rows.map((r) => r.d)),
        column("ks_p_value", "float64", rows.map((r) => r.ksP)),
        column("note", "string", rows.map((r) => r.note)),
      ]),
      diagnostics: [fits[0] ? `${LABEL[fits[0].distribution]} fits best (AIC ${fits[0].aic.toFixed(1)}) of ${fits.length}` : "No family fits these numbers"],
    };
  },
});

