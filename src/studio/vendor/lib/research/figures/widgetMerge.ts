import type { DashboardWidget } from '@/components/studio/dashboard/types';
export function widgetBaseline(widget: DashboardWidget) {
  const baseline = { ...widget }; delete baseline.research;
  return structuredClone(baseline);
}
/** Generated updates replace only fields which still equal their previous generated baseline. */
export function mergeResearchWidget(current: DashboardWidget, generated: DashboardWidget): DashboardWidget {
  const baseline = current.research?.baseline;
  if (!baseline) return { ...current, research: { ...generated.research!, baseline: widgetBaseline(generated), overrides: ['legacy-widget'] } };
  const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
  const merged = { ...generated }, overrides: string[] = [];
  for (const key of Object.keys(widgetBaseline(generated)) as (keyof Omit<DashboardWidget, 'research'>)[]) {
    if (key === 'marks') {
      const marks = { ...generated.marks };
      for (const field of new Set([...Object.keys(current.marks), ...Object.keys(generated.marks)])) {
        const property = field as keyof DashboardWidget['marks'];
        if (!same(current.marks[property], baseline.marks[property])) { Object.assign(marks, { [property]: current.marks[property] }); overrides.push('marks.' + property); }
      }
      merged.marks = marks;
    } else if (!same(current[key], baseline[key])) { Object.assign(merged, { [key]: current[key] }); overrides.push(key); }
  }
  merged.research = { ...generated.research!, baseline: widgetBaseline(generated), overrides };
  return merged;
}
