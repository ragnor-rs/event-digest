/**
 * Seeds the interest matching fixtures from matches a past pipeline run already
 * cached, so labelling starts from the model's answers and is then corrected by
 * hand rather than written from nothing.
 *
 * Every event that reached step 8 has a cached answer in the pipeline's
 * `matching_interests` store, so that store is the pool. Events the model
 * matched and events it matched to nothing are sampled apart, because the
 * second kind is most of what reaches the step and would crowd out the first.
 * Only answers cached for the interests configured now are read: an answer
 * given against another list judged the event by interests the labels cannot
 * use, and an empty one would be seeded as "matches nothing" against this one.
 *
 * The seeded labels are the model's answers, at whatever threshold the cache
 * was written under. They are a starting point, not ground truth: read each
 * post and correct them by hand.
 *
 * Refuses to overwrite an existing fixtures file, which holds hand corrections.
 *
 * Usage: npm run eval:interests:seed -- [--from <pipeline cache dir>] [--matched <n>] [--unmatched <n>]
 */
import * as path from 'node:path';

import dotenv from 'dotenv';

import { fixturesDir, INTEREST_FIXTURES_FILE, InterestFixture } from './fixtures';
import {
  cacheDirArg,
  countArg,
  linkOf,
  messageLookup,
  pipelineConfig,
  readStore,
  runSeed,
  sample,
  seedTarget,
  writeSeed,
} from './seed';
import { buildCacheVariant } from '../../src/cache-variant';
import { Cache } from '../../src/data/cache';
import { InterestMatch } from '../../src/domain/entities';
import { Logger } from '../../src/shared/logger';

const DEFAULT_MATCHED = 80;
const DEFAULT_UNMATCHED = 40;

function main(): void {
  dotenv.config();
  const config = pipelineConfig(['--from', '--matched', '--unmatched']);
  const cacheDir = cacheDirArg();
  const counts = {
    matched: countArg('--matched', DEFAULT_MATCHED),
    unmatched: countArg('--unmatched', DEFAULT_UNMATCHED),
  };
  const outFile = seedTarget(path.join(fixturesDir(), INTEREST_FIXTURES_FILE));

  const answers = readStore<Record<string, InterestMatch[]>>(cacheDir, 'matching_interests');
  const lookup = messageLookup(cacheDir);
  // Read through the pipeline's own key, so only answers given for today's
  // interests, model, effort and prompt are taken. Nothing is written back.
  const cache = new Cache(new Logger(false), buildCacheVariant(config), cacheDir);

  const pool = new Map<string, InterestFixture>();
  for (const key of Object.keys(answers)) {
    const link = linkOf(key);
    if (pool.has(link)) continue;
    const matches = cache.getMatchingInterestsCache(link, config.userInterests);
    if (matches === undefined) continue;
    const message = lookup(link);
    if (!message) continue;
    pool.set(link, {
      link,
      timestamp: message.timestamp,
      content: message.content,
      interests: matches.filter((m) => m.confidence >= config.minInterestConfidence).map((m) => m.interest),
    });
  }

  const all = [...pool.values()];
  const fixtures = [
    ...sample(
      all.filter((f) => f.interests.length > 0),
      counts.matched
    ),
    ...sample(
      all.filter((f) => f.interests.length === 0),
      counts.unmatched
    ),
  ];
  writeSeed(outFile, fixtures, cacheDir, pool.size);
}

runSeed(main);
