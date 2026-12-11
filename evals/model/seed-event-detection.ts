/**
 * Seeds the event detection fixtures from verdicts a past pipeline run already
 * cached, so labelling starts from the model's answers and is then corrected by
 * hand rather than written from nothing.
 *
 * Every message that reached step 4 has a cached verdict in the pipeline's
 * `messages` store, so that store is the pool. The sample takes as many cached
 * announcements as non-announcements, ordered by a hash of the link, which
 * spreads it across sources and makes a reseed pick the same messages.
 *
 * The seeded `event` label is the model's verdict, before any threshold. It is
 * a starting point, not ground truth: read each one and correct it by hand.
 *
 * Refuses to overwrite an existing fixtures file, which holds hand corrections.
 *
 * Usage: npm run eval:detection:seed -- [--from <pipeline cache dir>] [--per-class <n>]
 */
import * as path from 'node:path';

import dotenv from 'dotenv';

import { DETECTION_FIXTURES_FILE, DetectionFixture, fixturesDir } from './fixtures';
import {
  cacheDirArg,
  countArg,
  linkOf,
  messageLookup,
  readStore,
  runSeed,
  sample,
  seedTarget,
  writeSeed,
} from './seed';

const DEFAULT_PER_CLASS = 75;

function main(): void {
  dotenv.config();
  const cacheDir = cacheDirArg();
  const perClass = countArg('--per-class', DEFAULT_PER_CLASS);
  const outFile = seedTarget(path.join(fixturesDir(), DETECTION_FIXTURES_FILE));

  const verdicts = readStore<Record<string, boolean | { isEvent: boolean }>>(cacheDir, 'messages');
  const lookup = messageLookup(cacheDir);

  const pool = new Map<string, DetectionFixture>();
  for (const [key, verdict] of Object.entries(verdicts)) {
    const link = linkOf(key);
    if (pool.has(link)) continue;
    const message = lookup(link);
    if (!message) continue;
    pool.set(link, { ...message, event: typeof verdict === 'boolean' ? verdict : verdict.isEvent });
  }

  const all = [...pool.values()];
  const fixtures = [
    ...sample(
      all.filter((f) => f.event),
      perClass
    ),
    ...sample(
      all.filter((f) => !f.event),
      perClass
    ),
  ];
  writeSeed(outFile, fixtures, cacheDir, pool.size);
}

runSeed(main);
