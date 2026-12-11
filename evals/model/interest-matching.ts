/**
 * Interest matching (step 8) eval: runs the step over labelled fixtures and
 * reports precision and recall for each configured interest and overall, at the
 * configured confidence threshold.
 *
 * Runs on demand and never in CI, for the reasons `event-detection.ts` gives.
 * Configuration is the pipeline's own: the interests are `userInterests`, which
 * the model is shown, and a match counts only at or above
 * `minInterestConfidence`. The step caches every match the model named with its
 * confidence and applies the threshold on read, so retuning it makes no model
 * calls; changing the interests re-asks, since they are part of the prompt.
 *
 * Three kinds of figure are printed. Per interest, over the matches naming it.
 * Overall, over every (event, interest) pair — micro-averaged, so a common
 * interest weighs more than a rare one. And whether an event reaches the digest
 * at all, which is what the step decides for the reader: it drops an event that
 * matches nothing. The result is cached under a link scoped to the post's text
 * (`runLink`), so correcting a fixture's text re-asks the model.
 */
import * as path from 'node:path';

import dotenv from 'dotenv';

import { fixturesDir, InterestFixture, loadInterestFixtures } from './fixtures';
import { CountingClient, formatRatio, MIN_FIXTURES, runEval, runLink } from './harness';
import { buildCacheVariant } from '../../src/cache-variant';
import { parseArgs, getStepReasoningEffort } from '../../src/config';
import { Cache } from '../../src/data/cache';
import { GPT_MODEL } from '../../src/data/openai-client';
import { AttendanceMode, DigestEvent } from '../../src/domain/entities';
import { filterByInterests } from '../../src/domain/services/interest-matcher';
import { Logger } from '../../src/shared/logger';

/** The link a fixture is run and cached under, scoped to what step 8's prompt is built from. */
function interestLink(fixture: InterestFixture): string {
  return runLink(fixture.link, [fixture.content]);
}

function toEvent(fixture: InterestFixture): DigestEvent {
  return {
    message: {
      timestamp: new Date(fixture.timestamp),
      content: fixture.content,
      link: interestLink(fixture),
      originId: fixture.link,
    },
    // Step 8 reads only the message; these are there because its debug entries record them.
    event_type_classification: { type: AttendanceMode.OFFLINE, confidence: 1 },
    start_datetime: new Date(fixture.timestamp),
  };
}

interface Counts {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
}

function line(name: string, counts: Counts): string {
  const predicted = counts.truePositives + counts.falsePositives;
  const labelled = counts.truePositives + counts.falseNegatives;
  return (
    `${name}: precision ${formatRatio(counts.truePositives, predicted)}, ` +
    `recall ${formatRatio(counts.truePositives, labelled)}`
  );
}

async function main(): Promise<void> {
  dotenv.config();
  const config = parseArgs();
  if (config.userInterests.length === 0) {
    throw new Error('userInterests is empty, so step 8 matches nothing; configure the interests the labels name');
  }
  const configured = new Set(config.userInterests);
  const dir = fixturesDir();
  const fixtures = loadInterestFixtures(dir);
  for (const f of fixtures) {
    const unknown = f.interests.filter((interest) => !configured.has(interest));
    if (unknown.length > 0) {
      throw new Error(
        `Fixture ${f.link} is labelled with ${unknown.map((i) => `"${i}"`).join(', ')}, which userInterests does not name`
      );
    }
  }

  const matching = fixtures.filter((f) => f.interests.length > 0);
  if (fixtures.length < MIN_FIXTURES || matching.length === 0 || matching.length === fixtures.length) {
    throw new Error(
      `The interest fixtures hold ${fixtures.length} events (${matching.length} matching some interest); ` +
        `at least ${MIN_FIXTURES} are needed, with events that match and events that do not among them.`
    );
  }

  const logger = new Logger(false);
  const cache = new Cache(logger, buildCacheVariant(config), path.join(dir, 'cache'));
  const client = new CountingClient(logger);
  await filterByInterests(fixtures.map(toEvent), config, client, cache, [], logger);

  // The store holds every match the model named; the threshold is applied here, as the step applies it on read.
  const predicted = new Map<string, Set<string> | undefined>(
    fixtures.map((f) => {
      const answer = cache.getMatchingInterestsCache(interestLink(f), config.userInterests);
      return [
        f.link,
        answer && new Set(answer.filter((m) => m.confidence >= config.minInterestConfidence).map((m) => m.interest)),
      ];
    })
  );
  const unanswered = fixtures.filter((f) => predicted.get(f.link) === undefined);

  const perInterest = new Map<string, Counts>(
    config.userInterests.map((interest) => [interest, { truePositives: 0, falsePositives: 0, falseNegatives: 0 }])
  );
  const overall: Counts = { truePositives: 0, falsePositives: 0, falseNegatives: 0 };
  const reaches: Counts = { truePositives: 0, falsePositives: 0, falseNegatives: 0 };
  for (const f of fixtures) {
    const got = predicted.get(f.link) ?? new Set<string>();
    const want = new Set(f.interests);
    for (const interest of config.userInterests) {
      const counts = perInterest.get(interest)!;
      const field: keyof Counts | undefined =
        got.has(interest) && want.has(interest)
          ? 'truePositives'
          : got.has(interest)
            ? 'falsePositives'
            : want.has(interest)
              ? 'falseNegatives'
              : undefined;
      if (field) {
        counts[field]++;
        overall[field]++;
      }
    }
    if (got.size > 0 && want.size > 0) reaches.truePositives++;
    else if (got.size > 0) reaches.falsePositives++;
    else if (want.size > 0) reaches.falseNegatives++;
  }

  console.log(
    `\nInterest matching — ${fixtures.length} labelled events (${matching.length} matching some interest, ` +
      `${fixtures.length - matching.length} matching none), ${config.userInterests.length} interests`
  );
  console.log(`  model: ${GPT_MODEL}`);
  console.log(`  reasoning effort: ${getStepReasoningEffort(config, 'interestMatching')}`);
  console.log(`  threshold: ${config.minInterestConfidence}`);
  console.log(`  ${line('overall (event, interest) pairs', overall)}`);
  console.log(`  ${line('event reaches the digest', reaches)}`);
  console.log(`  model calls: ${client.calls}`);
  console.log('  per interest (labelled events in brackets; interests nobody labelled or predicted are omitted):');
  for (const [interest, counts] of perInterest) {
    if (counts.truePositives + counts.falsePositives + counts.falseNegatives === 0) continue;
    console.log(`    ${line(`${interest} [${counts.truePositives + counts.falseNegatives}]`, counts)}`);
  }
  for (const f of unanswered) {
    console.log(`  no answer: ${f.link}`);
  }
  for (const f of fixtures) {
    const got = predicted.get(f.link);
    if (got === undefined) continue;
    const missed = f.interests.filter((interest) => !got.has(interest));
    const extra = [...got].filter((interest) => !f.interests.includes(interest));
    if (missed.length > 0) console.log(`  missed: ${f.link} — ${missed.join('; ')}`);
    if (extra.length > 0) console.log(`  extra: ${f.link} — ${extra.join('; ')}`);
  }
}

runEval(main);
