import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * One measured quality figure and the floor it must not fall below.
 *
 * `hits` and `total` are what the ratio was computed from, printed beside it so
 * a reader can tell 0.9 of 10 from 0.9 of 1,000.
 */
export interface Metric {
  name: string;
  hits: number;
  total: number;
  floor: number;
}

/**
 * The share `hits / total`. An empty denominator counts as fully met: a metric
 * over nothing has nothing to get wrong, and the eval's other metric is what
 * catches the degenerate case (merging nothing scores no precision pairs, and
 * zero recall).
 */
export function ratio(metric: Pick<Metric, 'hits' | 'total'>): number {
  return metric.total === 0 ? 1 : metric.hits / metric.total;
}

/** Loads a labelled data set kept beside the evals. */
export function loadCases<T>(file: string): T {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', file), 'utf8')) as T;
}

/**
 * Prints every metric of one eval and then fails if any is under its floor.
 *
 * All metrics are printed before any assertion, so a run that fails on one still
 * shows the rest.
 */
export function report(evalName: string, examples: number, metrics: Metric[]): void {
  console.log(`\n${evalName} — ${examples} labelled examples`);
  for (const metric of metrics) {
    const value = ratio(metric);
    const verdict = value >= metric.floor ? 'ok' : 'BELOW FLOOR';
    console.log(
      `  ${metric.name}: ${value.toFixed(3)} (${metric.hits}/${metric.total}), floor ${metric.floor.toFixed(2)} — ${verdict}`
    );
  }
  for (const metric of metrics) {
    assert.ok(
      ratio(metric) >= metric.floor,
      `${evalName}: ${metric.name} ${ratio(metric).toFixed(3)} is below its floor ${metric.floor}`
    );
  }
}
