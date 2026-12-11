/**
 * Schedule extraction (step 6) eval: runs the step over labelled fixtures and
 * reports how often the start it extracts is the start the post states.
 *
 * Runs on demand and never in CI, for the reasons `event-detection.ts` gives.
 * Configuration is the pipeline's own, so `--schedule-extraction-reasoning-effort`
 * and the other CLI overrides retune one run.
 *
 * What is scored is the extraction alone — the date and time the model read out
 * of the post, as the pipeline caches it. The step's policy after that (past
 * events, `weeklyTimeslots`, `includeEventsWithoutTime`) is configuration, and a
 * fixture taken months ago would otherwise fail as "in the past".
 *
 * The step's prompt names today's date, against which the model resolves a
 * relative date. Each fixture records the day it was taken and the step is run
 * with that day as today, one call per day, so a label stays correct however
 * long after its capture the eval runs. The result is cached under a link
 * scoped to the day, the post's text and its posting time (`runLink`), so
 * correcting any of them re-asks the model.
 */
import * as path from 'node:path';

import dotenv from 'dotenv';

import { fixturesDir, loadScheduleFixtures, ScheduleFixture } from './fixtures';
import { CountingClient, formatRatio, MIN_FIXTURES, runEval, runLink } from './harness';
import { buildCacheVariant } from '../../src/cache-variant';
import { parseArgs, getStepReasoningEffort } from '../../src/config';
import { Cache } from '../../src/data/cache';
import { GPT_MODEL } from '../../src/data/openai-client';
import { AttendanceMode, DigestEvent } from '../../src/domain/entities';
import { CachedSchedule } from '../../src/domain/interfaces';
import { filterBySchedule } from '../../src/domain/services/schedule-matcher';
import { formatEventDateTime, parseEventDateTime } from '../../src/shared/date-utils';
import { Logger } from '../../src/shared/logger';

/** The link a fixture is run and cached under, scoped to what step 6's prompt is built from. */
function scheduleLink(fixture: ScheduleFixture): string {
  return runLink(fixture.link, [fixture.content, fixture.timestamp, fixture.takenOn]);
}

/** Noon on the fixture's day, in local time, so no timezone offset moves it to a neighbouring date. */
function takenOnDate(takenOn: string): Date {
  return new Date(`${takenOn}T12:00:00`);
}

/** Whether an extracted start is the labelled one: the same minute, the same day with no time, or both undated. */
function matches(label: CachedSchedule | null, extracted: CachedSchedule | null): boolean {
  if (label === null || extracted === null) return label === extracted;
  if (label.timeKnown !== extracted.timeKnown) return false;
  if (label.timeKnown) return label.datetime.getTime() === extracted.datetime.getTime();
  return label.datetime.toDateString() === extracted.datetime.toDateString();
}

function describe(schedule: CachedSchedule | null | undefined): string {
  if (schedule === undefined) return 'no answer';
  return schedule === null ? 'unknown' : formatEventDateTime(schedule.datetime, schedule.timeKnown);
}

function toEvent(fixture: ScheduleFixture): DigestEvent {
  return {
    message: {
      timestamp: new Date(fixture.timestamp),
      content: fixture.content,
      link: scheduleLink(fixture),
      originId: fixture.link,
    },
    // Step 6 reads only the message; the type is there because its debug entries record it.
    event_type_classification: { type: AttendanceMode.OFFLINE, confidence: 1 },
  };
}

async function main(): Promise<void> {
  dotenv.config();
  const config = parseArgs();
  const dir = fixturesDir();
  const fixtures = loadScheduleFixtures(dir, parseEventDateTime);
  const labels = new Map<string, CachedSchedule | null>(
    fixtures.map((f) => {
      const parsed = parseEventDateTime(f.start);
      return [f.link, parsed && { datetime: parsed.date, timeKnown: parsed.timeKnown }];
    })
  );

  const timed = fixtures.filter((f) => labels.get(f.link)?.timeKnown === true);
  const dateOnly = fixtures.filter((f) => labels.get(f.link)?.timeKnown === false);
  const undated = fixtures.filter((f) => labels.get(f.link) === null);
  if (fixtures.length < MIN_FIXTURES || dateOnly.length === 0 || undated.length === 0) {
    throw new Error(
      `The schedule fixtures hold ${fixtures.length} messages (${dateOnly.length} date-only, ${undated.length} undated); ` +
        `at least ${MIN_FIXTURES} are needed, with date-only and undated posts among them.`
    );
  }

  const logger = new Logger(false);
  const cache = new Cache(logger, buildCacheVariant(config), path.join(dir, 'cache'));
  const client = new CountingClient(logger);

  // One run per day taken, since the prompt names a single "today" per batch.
  const days = [...new Set(fixtures.map((f) => f.takenOn))].sort();
  for (const day of days) {
    const events = fixtures.filter((f) => f.takenOn === day).map(toEvent);
    await filterBySchedule(events, config, client, cache, [], logger, takenOnDate(day));
  }

  // The store holds what the model answered, before any of the step's policy.
  const extracted = new Map(fixtures.map((f) => [f.link, cache.getScheduledEventCache(scheduleLink(f))]));
  const correct = (f: ScheduleFixture): boolean => {
    const answer = extracted.get(f.link);
    return answer !== undefined && matches(labels.get(f.link) ?? null, answer);
  };
  const noTimeMarked = dateOnly.filter((f) => extracted.get(f.link)?.timeKnown === false);
  const undatedReported = undated.filter((f) => extracted.get(f.link) === null);

  console.log(
    `\nSchedule extraction — ${fixtures.length} fixtures (${timed.length} with a time, ` +
      `${dateOnly.length} date-only, ${undated.length} undated), taken on ${days.length} day(s)`
  );
  console.log(`  model: ${GPT_MODEL}`);
  console.log(`  reasoning effort: ${getStepReasoningEffort(config, 'scheduleExtraction')}`);
  console.log(`  exact start: ${formatRatio(fixtures.filter(correct).length, fixtures.length)}`);
  console.log(`  date-only marked as having no time: ${formatRatio(noTimeMarked.length, dateOnly.length)}`);
  console.log(`  undated reported as undated: ${formatRatio(undatedReported.length, undated.length)}`);
  console.log(`  model calls: ${client.calls}`);
  for (const f of fixtures.filter((f) => !correct(f))) {
    console.log(`  wrong: ${f.link} — labelled ${f.start}, extracted ${describe(extracted.get(f.link))}`);
  }
}

runEval(main);
