/**
 * Seeds the location matching fixtures from locations a past pipeline run
 * already cached, so labelling starts from the model's answers and is then
 * corrected by hand rather than written from nothing.
 *
 * Every event that reached step 7 has a cached location in the pipeline's
 * `event_locations` store, so that store is the pool. The three kinds of answer
 * are sampled apart — matched to a configured location, a place outside all of
 * them, and no place at all — because the last two are a small share of what
 * reaches the step.
 *
 * The seeded labels are the model's answers, before any threshold. They are a
 * starting point, not ground truth: read each post and correct them by hand.
 * `source` is the channel's title as the pipeline's entity file holds it, since
 * that is what the step is shown at run time and a venue name alone often does
 * not say which city it is in. The file knows only channels configured by
 * handle and already fetched since titles were kept; for any other post the
 * field is left out, and is added by hand where the label depends on it.
 * `roundup` is the parent post of a step 3 fragment, which the pipeline shows
 * the step beside the fragment because a roundup names its city in a heading.
 *
 * Refuses to overwrite an existing fixtures file, which holds hand corrections.
 *
 * Usage: npm run eval:location:seed -- [--from <pipeline cache dir>] [--inside <n>] [--outside <n>] [--no-place <n>]
 */
import * as path from 'node:path';

import dotenv from 'dotenv';

import { fixturesDir, LOCATION_FIXTURES_FILE, LocationFixture } from './fixtures';
import {
  cacheDirArg,
  countArg,
  linkOf,
  localDay,
  messageLookup,
  parentLinkOf,
  readStore,
  sourceTitles,
  runSeed,
  sample,
  seedTarget,
  writeSeed,
} from './seed';
import { EventLocation } from '../../src/domain/entities';

const DEFAULT_INSIDE = 60;
const DEFAULT_OUTSIDE = 45;
const DEFAULT_NO_PLACE = 20;

function main(): void {
  dotenv.config();
  const cacheDir = cacheDirArg();
  const counts = {
    inside: countArg('--inside', DEFAULT_INSIDE),
    outside: countArg('--outside', DEFAULT_OUTSIDE),
    noPlace: countArg('--no-place', DEFAULT_NO_PLACE),
  };
  const outFile = seedTarget(path.join(fixturesDir(), LOCATION_FIXTURES_FILE));

  const locations = readStore<Record<string, EventLocation | null>>(cacheDir, 'event_locations');
  const lookup = messageLookup(cacheDir);
  const titleOf = sourceTitles(cacheDir);

  const pool = new Map<string, LocationFixture>();
  for (const [key, location] of Object.entries(locations)) {
    // A link can have several entries — one per prompt, effort and source the
    // step was asked under — and the store appends, so the last is the newest
    // asking. That is the one whose label belongs beside the current source.
    const link = linkOf(key);
    const message = lookup(link);
    if (!message) continue;
    const source = titleOf(link);
    const parentLink = parentLinkOf(link);
    const roundup = parentLink === undefined ? undefined : lookup(parentLink)?.content;
    pool.set(link, {
      ...message,
      ...(source !== undefined && { source }),
      ...(roundup !== undefined && { roundup }),
      takenOn: localDay(new Date(message.timestamp)),
      namesPlace: location !== null,
      matchedLocation: location?.matched_location ?? null,
      venue: location?.venue ?? null,
    });
  }

  const all = [...pool.values()];
  const fixtures = [
    ...sample(
      all.filter((f) => f.matchedLocation !== null),
      counts.inside
    ),
    ...sample(
      all.filter((f) => f.namesPlace && f.matchedLocation === null),
      counts.outside
    ),
    ...sample(
      all.filter((f) => !f.namesPlace),
      counts.noPlace
    ),
  ];
  writeSeed(outFile, fixtures, cacheDir, pool.size);
}

runSeed(main);
