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
 * A size the data set must keep, so that a set shrunk by a later edit fails
 * rather than producing a confident figure over too few examples.
 */
export interface Minimum {
  name: string;
  actual: number;
  minimum: number;
}

/** Loads a labelled data set kept beside the evals. */
export function loadCases<T>(file: string): T {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', file), 'utf8')) as T;
}

/**
 * The share `hits / total`, or undefined where there is nothing to divide by.
 *
 * Undefined fails the floor: a metric over nothing measured nothing, and
 * scoring it as met would let an emptied data set pass.
 */
export function ratio(metric: Pick<Metric, 'hits' | 'total'>): number | undefined {
  return metric.total === 0 ? undefined : metric.hits / metric.total;
}

function meetsFloor(metric: Metric): boolean {
  const value = ratio(metric);
  return value !== undefined && value >= metric.floor;
}

/**
 * Prints every metric and size of one eval, then fails if any metric is under
 * its floor or measured nothing, or any size is under its minimum.
 *
 * Everything is printed before any assertion, so a run that fails on one still
 * shows the rest.
 */
export function report(evalName: string, examples: number, metrics: Metric[], minimums: Minimum[] = []): void {
  console.log(`\n${evalName} — ${examples} labelled examples`);
  for (const metric of metrics) {
    const value = ratio(metric);
    const shown = value === undefined ? 'n/a' : value.toFixed(3);
    const verdict = meetsFloor(metric) ? 'ok' : value === undefined ? 'MEASURED NOTHING' : 'BELOW FLOOR';
    console.log(
      `  ${metric.name}: ${shown} (${metric.hits}/${metric.total}), floor ${metric.floor.toFixed(2)} — ${verdict}`
    );
  }
  for (const size of minimums) {
    const verdict = size.actual >= size.minimum ? 'ok' : 'TOO FEW';
    console.log(`  ${size.name}: ${size.actual}, minimum ${size.minimum} — ${verdict}`);
  }
  for (const metric of metrics) {
    assert.ok(
      meetsFloor(metric),
      `${evalName}: ${metric.name} ${ratio(metric)?.toFixed(3) ?? 'measured nothing'} is below its floor ${metric.floor}`
    );
  }
  for (const size of minimums) {
    assert.ok(
      size.actual >= size.minimum,
      `${evalName}: ${size.name} ${size.actual} is under its minimum ${size.minimum}`
    );
  }
}
