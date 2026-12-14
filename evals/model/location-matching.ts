/**
 * Location matching (step 7) eval: runs the step over labelled fixtures and
 * reports how often it puts an event in the configured location the post puts
 * it in, and how often it reads out the venue the post names.
 *
 * Runs on demand and never in CI, for the reasons `event-detection.ts` gives.
 * Configuration is the pipeline's own: the configured locations are
 * `locationFilter`, which the model is shown, and a match counts only at or
 * above `minLocationConfidence`, as the pipeline applies it on read — so
 * retuning the threshold makes no model calls.
 *
 * The fixtures cover three kinds of post, each scored on its own line: an event
 * inside a configured location (right when matched to it), an event outside
 * all of them (right when the model names a place and matches none), and a post
 * that names no place (right when the model answers with no place). Those are
 * the answers that send each kind the way the pipeline should send it; what
 * `includeEventsWithoutLocation` then does with a placeless event is
 * configuration and is not scored. The result is cached under a link scoped to
 * the post's text, its source and the roundup it was split from (`runLink`), so
 * correcting any of them re-asks the model.
 */
import * as path from 'node:path';

import dotenv from 'dotenv';

import { fixturesDir, loadLocationFixtures, LocationFixture } from './fixtures';
import { CountingClient, formatRatio, MIN_FIXTURES, runEval, runLink } from './harness';
import { buildCacheVariant } from '../../src/cache-variant';
import { parseArgs, getStepReasoningEffort } from '../../src/config';
import { Cache } from '../../src/data/cache';
import { GPT_MODEL } from '../../src/data/openai-client';
import { AttendanceMode, DigestEvent, EventLocation } from '../../src/domain/entities';
import { filterByLocation } from '../../src/domain/services/location-matcher';
import { Logger } from '../../src/shared/logger';

/** A name as compared: case, quotes and spacing are how two writers differ on one name, not a different name. */
function normalizeName(name: string | null | undefined): string | null {
  if (!name) return null;
  const normalized = name
    .toLowerCase()
    .replace(/["'«»“”„]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized === '' ? null : normalized;
}

/**
 * Shorter than this, a name is too generic to identify a venue by containment
 * alone ("bar", "pub"); it still matches when the two names are equal.
 */
const MIN_CONTAINED_NAME = 4;

/**
 * Whether an extracted venue is the labelled one. Equal names match, and so
 * does one name containing the other: the model and a labeller name one venue
 * with and without its type or its host ("Ресторан Titsiani" and "Titsiani",
 * "360 Sky Bar (Sheraton)" and "360 Sky Bar"), which is wording, not a
 * different venue. Both absent also matches.
 */
function sameVenue(extracted: string | null | undefined, label: string | null): boolean {
  const a = normalizeName(extracted);
  const b = normalizeName(label);
  if (a === null || b === null) return a === b;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= MIN_CONTAINED_NAME && longer.includes(shorter);
}

/** The link a fixture is run and cached under, scoped to what step 7's prompt is built from. */
function locationLink(fixture: LocationFixture): string {
  return runLink(fixture.link, [fixture.content, fixture.source, fixture.roundup]);
}

function toEvent(fixture: LocationFixture): DigestEvent {
  return {
    message: {
      timestamp: new Date(fixture.timestamp),
      content: fixture.content,
      link: locationLink(fixture),
      originId: fixture.link,
      source: fixture.source,
      roundup: fixture.roundup,
    },
    // Step 7 reads only the message; the type is there because its debug entries record it.
    event_type_classification: { type: AttendanceMode.OFFLINE, confidence: 1 },
  };
}

async function main(): Promise<void> {
  dotenv.config();
  const config = parseArgs();
  if (config.locationFilter.length === 0) {
    throw new Error('locationFilter is empty, so step 7 matches nothing; configure the locations the labels name');
  }
  const configured = new Map(config.locationFilter.map((location) => [normalizeName(location), location]));
  const dir = fixturesDir();
  const fixtures = loadLocationFixtures(dir);
  for (const f of fixtures) {
    if (f.matchedLocation !== null && !configured.has(normalizeName(f.matchedLocation))) {
      throw new Error(
        `Fixture ${f.link} is labelled "${f.matchedLocation}", which locationFilter (${config.locationFilter.join(', ')}) does not name`
      );
    }
  }

  const inside = fixtures.filter((f) => f.matchedLocation !== null);
  const outside = fixtures.filter((f) => f.namesPlace && f.matchedLocation === null);
  const noPlace = fixtures.filter((f) => !f.namesPlace);
  if (fixtures.length < MIN_FIXTURES || inside.length === 0 || outside.length === 0 || noPlace.length === 0) {
    throw new Error(
      `The location fixtures hold ${fixtures.length} messages (${inside.length} inside, ${outside.length} outside, ` +
        `${noPlace.length} naming no place); at least ${MIN_FIXTURES} are needed, with all three kinds among them.`
    );
  }

  const logger = new Logger(false);
  const cache = new Cache(logger, buildCacheVariant(config), path.join(dir, 'cache'));
  const client = new CountingClient(logger);
  await filterByLocation(fixtures.map(toEvent), config, client, cache, [], logger);

  // The store holds what the model answered; the threshold is applied here, as the pipeline applies it on read.
  const extracted = new Map(
    fixtures.map((f) => [f.link, cache.getEventLocationCache(locationLink(f), config.locationFilter, f.source)])
  );
  const matchedOf = (location: EventLocation | null | undefined): string | null =>
    location?.matched_location && location.confidence >= config.minLocationConfidence
      ? normalizeName(location.matched_location)
      : null;
  // What each kind needs is what decides the event's fate in step 7: an event
  // inside is kept only when matched to its location; one outside is dropped
  // only when the model names a place it does not match, since a "no place"
  // answer is kept under includeEventsWithoutLocation; and a post naming no
  // place is treated as such only when the model answers with no place.
  const locationRight = (f: LocationFixture): boolean => {
    const answer = extracted.get(f.link);
    if (answer === undefined) return false;
    if (f.matchedLocation !== null) return matchedOf(answer) === normalizeName(f.matchedLocation);
    if (f.namesPlace) return answer !== null && matchedOf(answer) === null;
    return answer === null;
  };
  const venueRight = (f: LocationFixture): boolean =>
    extracted.get(f.link) !== undefined && sameVenue(extracted.get(f.link)?.venue, f.venue);
  const count = (set: LocationFixture[], test: (f: LocationFixture) => boolean): string =>
    formatRatio(set.filter(test).length, set.length);

  console.log(
    `\nLocation matching — ${fixtures.length} fixtures (${inside.length} inside a configured location, ` +
      `${outside.length} outside, ${noPlace.length} naming no place)`
  );
  console.log(`  model: ${GPT_MODEL}`);
  console.log(`  reasoning effort: ${getStepReasoningEffort(config, 'locationExtraction')}`);
  console.log(`  locations: ${config.locationFilter.join(', ')}`);
  console.log(`  threshold: ${config.minLocationConfidence}`);
  console.log(`  matched location: ${count(fixtures, locationRight)}`);
  console.log(`    inside: ${count(inside, locationRight)}`);
  console.log(`    outside: ${count(outside, locationRight)}`);
  console.log(`    naming no place: ${count(noPlace, locationRight)}`);
  console.log(`  venue: ${count(fixtures, venueRight)}`);
  console.log(`  model calls: ${client.calls}`);
  for (const f of fixtures) {
    const answer = extracted.get(f.link);
    const shown =
      answer === undefined
        ? 'no answer'
        : answer === null
          ? 'no place'
          : `${answer.matched_location ?? 'no match'} ${answer.confidence}, venue ${answer.venue ?? 'none'}`;
    if (!locationRight(f)) {
      console.log(`  wrong location: ${f.link} — labelled ${f.matchedLocation ?? 'none'}, extracted ${shown}`);
    }
    if (!venueRight(f)) {
      console.log(`  wrong venue: ${f.link} — labelled ${f.venue ?? 'none'}, extracted ${shown}`);
    }
  }
}

runEval(main);
