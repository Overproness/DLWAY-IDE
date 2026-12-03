import type { FigureSpec, ResearchRun } from '../types';
import type { ChartType } from '@/components/studio/dashboard/types';
export type FigureMeasurements = { status: 'ready'; rows: Record<string, string | number | null>[]; columns: string[]; measures: string[]; chartType: ChartType; domain?: [number, number]; xDomain?: [number, number]; yDomain?: [number, number]; step?: 'before'; labels?: Record<string, string> } | { status: 'pending' | 'unsupported' | 'incomparable'; reason: string };

export function figureMeasurements(figure: FigureSpec, run: ResearchRun): FigureMeasurements {
  if (!figure.supported) return { status: 'unsupported', reason: figure.diagnostic || 'The figure family has no verified measurement mapping.' };
  if (run.status !== 'completed') return { status: 'pending', reason: 'Evaluation has not completed.' };
  if (!figure.experimentIds.includes(run.experimentId)) return { status: 'pending', reason: 'This figure requires a different experiment.' };
  if (figure.kind === 'learning_curve') {
    const observations = run.history.filter(row => row.metric === figure.metric.name && row.unit === figure.metric.unit);
    if (!observations.length) return { status: 'pending', reason: 'The run did not record the requested metric history.' };
    const series = [...new Set(observations.map(row => row.split))], epochs = [...new Set(observations.map(row => row.epoch))].sort((a, b) => a - b);
    return { status: 'ready', rows: epochs.map(epoch => Object.fromEntries([['epoch', epoch], ...series.map(split => [split, observations.find(row => row.epoch === epoch && row.split === split)?.value ?? null])])), columns: ['epoch', ...series], measures: series, chartType: 'line' };
  }
  if (run.metrics.length && !run.metrics.some(m => m.metric.split === figure.metric.split)) return { status: 'incomparable', reason: 'Requested split differs from the evaluated split.' };
  if (figure.kind === 'roc' || figure.kind === 'pr') {
    if (!figure.positiveClass || !run.classes.includes(figure.positiveClass)) return { status: 'pending', reason: 'Declare the positive class explicitly; class order does not imply it.' };
    if (figure.metric.averaging !== 'none') return { status: 'unsupported', reason: 'Only an explicitly scoped class versus the rest is supported; macro/micro curve aggregation is not inferred.' };
    const positive = run.classes.indexOf(figure.positiveClass), rows = run.predictions;
    if (!rows.length || rows.some(row => row.scores.length !== run.classes.length)) return { status: 'pending', reason: 'Full class-order score vectors are required.' };
    if (rows.some(row => !Number.isInteger(row.actual) || row.actual < 0 || row.actual >= run.classes.length || row.scores.some(score => !Number.isFinite(score) || score < 0 || score > 1) || Math.abs(row.scores.reduce((sum, score) => sum + score, 0) - 1) > 1e-4)) return { status: 'incomparable', reason: 'Predictions are not valid class-order probabilities.' };
    const positives = rows.filter(row => row.actual === positive).length, negatives = rows.length - positives;
    if (!positives || !negatives) return { status: 'incomparable', reason: 'Both positive and negative observations are required; the curve denominator is undefined.' };
    const ordered = [...rows].sort((a, b) => b.scores[positive] - a.scores[positive]);
    const points = [{ x: 0, value: figure.kind === 'roc' ? 0 : 1 }];
    let tp = 0, fp = 0, area = 0, previousX = 0, previousY = figure.kind === 'roc' ? 0 : 1;
    for (let start = 0; start < ordered.length;) {
      let end = start + 1;
      while (end < ordered.length && ordered[end].scores[positive] === ordered[start].scores[positive]) end++;
      for (const row of ordered.slice(start, end)) { if (row.actual === positive) tp++; else fp++; }
      const x = figure.kind === 'roc' ? fp / negatives : tp / positives;
      const y = figure.kind === 'roc' ? tp / positives : tp / (tp + fp);
      area += (x - previousX) * (figure.kind === 'roc' ? (y + previousY) / 2 : y);
      points.push({ x, value: y }); previousX = x; previousY = y; start = end;
    }
    const measure = (figure.kind === 'roc' ? 'TPR · AUC=' : 'Precision · AP=') + area.toPrecision(5);
    return { status: 'ready', rows: points.map(point => ({ x: point.x, [measure]: point.value })), columns: ['x', measure], measures: [measure], chartType: 'line', xDomain: [0, 1], yDomain: [0, 1], ...(figure.kind === 'pr' ? { step: 'before' as const } : {}) };
  }
  if (figure.kind === 'confusion_matrix') {
    const n = run.classes.length;
    if (!n || run.confusion.length !== n || run.confusion.some(row => row.length !== n)) return { status: 'pending', reason: 'Complete class-order confusion counts are unavailable.' };
    const columns = run.classes.map((_, i) => 'class_' + i), total = run.confusion.flat().reduce((a, b) => a + b, 0);
    const rows = run.confusion.map((counts, index) => ({ actual: run.classes[index], ...Object.fromEntries(counts.map((count, column) => {
      const denom = figure.normalization === 'row' ? counts.reduce((a, b) => a + b, 0) : figure.normalization === 'column' ? run.confusion.reduce((sum, row) => sum + row[column], 0) : figure.normalization === 'all' ? total : 1;
      return [columns[column], denom ? count / denom : null];
    })) }));
    return { status: 'ready', rows, columns: ['actual', ...columns], measures: columns, chartType: 'heatmap', domain: [0, figure.normalization === 'none' ? Math.max(1, ...run.confusion.flat()) : 1], labels: Object.fromEntries(columns.map((key, i) => [key, run.classes[i]])) };
  }
  if (figure.kind === 'regression_scatter' || figure.kind === 'residuals') {
    if (!run.predictions.length || run.classes.length) return { status: 'pending', reason: 'Regression predictions on the full split are unavailable.' };
    const key = figure.kind === 'residuals' ? 'residual' : 'predicted';
    return { status: 'ready', rows: run.predictions.map(row => ({ row: row.rowId, actual: row.actual, [key]: key === 'residual' ? row.actual - row.predicted : row.predicted })), columns: ['row', 'actual', key], measures: ['actual', key], chartType: 'scatter' };
  }
  if (figure.kind === 'method_comparison') {
    if (figure.experimentIds.length > 1) return { status: 'pending', reason: 'All declared comparison runs and protocol compatibility are required.' };
    const measured = run.metrics.find(m => m.metric.name === figure.metric.name && m.metric.split === figure.metric.split && m.metric.unit === figure.metric.unit && m.metric.averaging === figure.metric.averaging);
    if (!measured) return { status: 'incomparable', reason: 'Metric identity, unit or averaging differs.' };
    return { status: 'ready', rows: [{ method: 'This run (' + run.mode + ')', measured: measured.value }], columns: ['method', 'measured'], measures: ['measured'], chartType: 'column' };
  }
  return { status: 'unsupported', reason: 'Required measurements or experiment groups are not yet mapped for this figure family.' };
}
