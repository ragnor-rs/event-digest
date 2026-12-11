/**
 * Seeds the schedule extraction fixtures from starts a past pipeline run
 * already cached, so labelling starts from the model's answers and is then
 * corrected by hand rather than written from nothing.
 *
 * Every event that reached step 6 has a cached start in the pipeline's
 * `scheduled_events` store, so that store is the pool. The three kinds of
 * answer are sampled apart — a start with a time, a date with no time, and no
 * date at all — because the last two are a small share of what reaches the step
 * and a plain sample would hold almost none of them.
 *
 * The seeded `start` label is the model's answer, written in the form the
 * step's prompt asks for. It is a starting point, not ground truth: read each
 * post and correct it by hand, resolving a relative date ("tomorrow") against
 * the day it was posted. `takenOn` is that posting day, in local time, and the
 * eval hands it to the step as today — so the model is asked against the same
 * day the label is written for. The cached answer seeded here was produced
 * against whatever day the pipeline last ran, which nothing records, so it is
 * not the day to stamp.
 *
 * Refuses to overwrite an existing fixtures file, which holds hand corrections.
 *
 * Usage: npm run eval:schedule:seed -- [--from <pipeline cache dir>] [--timed <n>] [--date-only <n>] [--undated <n>]
 */
import * as path from 'node:path';

import { format } from 'date-fns';
import dotenv from 'dotenv';

import { fixturesDir, SCHEDULE_FIXTURES_FILE, ScheduleFixture } from './fixtures';
import {
  cacheDirArg,
  countArg,
  linkOf,
  localDay,
  messageLookup,
  readStore,
  runSeed,
  sample,
  seedTarget,
  writeSeed,
} from './seed';
import { DATE_ONLY_FORMAT, formatDateTime } from '../../src/shared/date-utils';

const DEFAULT_TIMED = 70;
const DEFAULT_DATE_ONLY = 40;
const DEFAULT_UNDATED = 20;

/** A cached start as the store holds it: legacy entries are a bare instant with the time known. */
type StoredSchedule = string | { datetime: string; timeKnown?: boolean } | null;

/** The label for a cached start, in the form the step's prompt asks the model for. */
function startLabel(stored: StoredSchedule): string {
  if (stored === null) return 'unknown';
  const { datetime, timeKnown } = typeof stored === 'string' ? { datetime: stored, timeKnown: true } : stored;
  const date = new Date(datetime);
  return timeKnown === false ? `${format(date, DATE_ONLY_FORMAT)} unknown` : formatDateTime(date);
}

function main(): void {
  dotenv.config();
  const cacheDir = cacheDirArg();
  const counts = {
    timed: countArg('--timed', DEFAULT_TIMED),
    dateOnly: countArg('--date-only', DEFAULT_DATE_ONLY),
    undated: countArg('--undated', DEFAULT_UNDATED),
  };
  const outFile = seedTarget(path.join(fixturesDir(), SCHEDULE_FIXTURES_FILE));

  const starts = readStore<Record<string, StoredSchedule>>(cacheDir, 'scheduled_events');
  const lookup = messageLookup(cacheDir);

  const pool = new Map<string, ScheduleFixture>();
  for (const [key, stored] of Object.entries(starts)) {
    const link = linkOf(key);
    if (pool.has(link)) continue;
    const message = lookup(link);
    if (!message) continue;
    pool.set(link, { ...message, takenOn: localDay(new Date(message.timestamp)), start: startLabel(stored) });
  }

  const all = [...pool.values()];
  const fixtures = [
    ...sample(
      all.filter((f) => /\d{2}:\d{2}$/.test(f.start)),
      counts.timed
    ),
    ...sample(
      all.filter((f) => f.start.endsWith(' unknown')),
      counts.dateOnly
    ),
    ...sample(
      all.filter((f) => f.start === 'unknown'),
      counts.undated
    ),
  ];
  writeSeed(outFile, fixtures, cacheDir, pool.size);
}

runSeed(main);
