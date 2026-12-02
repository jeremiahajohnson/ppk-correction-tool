export type AccuracyClass = 'good' | 'bad' | 'failed';

export interface AccuracyThresholds {
  /** Max horizontal std-dev (m) for a "good" position. */
  goodMaxSdH: number;
  /** A "good" position must come from a fixed (Q=1) solution. */
  requireFix: boolean;
}

export const DEFAULT_THRESHOLDS: AccuracyThresholds = { goodMaxSdH: 0.1, requireFix: true };

export interface Classifiable { status: string; q?: number; sdH?: number }

/** good = fixed (or any, if requireFix=false) with low sd; bad = corrected but float/high sd; failed = not corrected. */
export function classifyImage(r: Classifiable, t: AccuracyThresholds = DEFAULT_THRESHOLDS): AccuracyClass {
  if (r.status !== 'corrected') return 'failed';
  const qOk = t.requireFix ? r.q === 1 : r.q === 1 || r.q === 2;
  const sdOk = r.sdH !== undefined && isFinite(r.sdH) && r.sdH <= t.goodMaxSdH;
  return qOk && sdOk ? 'good' : 'bad';
}

export function countClasses(rs: Classifiable[], t: AccuracyThresholds = DEFAULT_THRESHOLDS): Record<AccuracyClass, number> {
  const c = { good: 0, bad: 0, failed: 0 };
  for (const r of rs) c[classifyImage(r, t)]++;
  return c;
}
