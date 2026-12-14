/**
 * Event type classification (step 5) eval: runs the step over labelled cases
 * and reports, per kind, how many it sends the way the pipeline should send
 * them under `skipOnlineEvents`.
 *
 * Two kinds of case, scored apart:
 * - a post that states an online format ("онлайн-лекция", a Zoom link) is
 *   right when the model answers online at or above
 *   `minEventClassificationConfidence`, which is what skips it;
 * - a post that states none is right when the step keeps it, which needs an
 *   answer other than online and a confidence at or above the threshold. Most
 *   of these name no place at all — one line of a roundup, a date, a time and a
 *   title — which the step once read as online and dropped. A post naming a
 *   venue and selling tickets "online" is among them, since buying a ticket
 *   online is not attending online.
 *
 * Runs on demand and never in CI, for the reasons `event-detection.ts` gives.
 * Unlike the other model evals its cases are committed, in
 * `evals/data/event-classification.json`: they are few, hand-picked, and
 * taken only from public channels. The cache still lives in
 * `EVAL_FIXTURES_DIR`, keyed as the pipeline keys step 5 (model + effort +
 * prompt), so a rerun with nothing changed makes no model calls; the
 * threshold is applied on read, so retuning it makes none either. Each case is
 * cached under a link scoped to its text (`runLink`), so correcting a case
 * re-asks the model.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import dotenv from 'dotenv';

import { fixturesDir } from './fixtures';
import { CountingClient, formatRatio, runEval, runLink } from './harness';
import { buildCacheVariant } from '../../src/cache-variant';
import { parseArgs, getStepReasoningEffort } from '../../src/config';
import { Cache } from '../../src/data/cache';
import { GPT_MODEL } from '../../src/data/openai-client';
import { AttendanceMode, DigestEvent } from '../../src/domain/entities';
import { classifyEventTypes } from '../../src/domain/services/event-classifier';
import { Logger } from '../../src/shared/logger';

const CASES_FILE = path.resolve(__dirname, '..', 'data', 'event-classification.json');

/**
 * The floors. Every post stating an online format has to be skipped. Of the
 * posts stating none, one may be lost: the cases include a roundup line
 * ("Coffee with DEVELOR") that gives the model nothing either way, and the
 * eval is meant to catch the step dropping silence again, not to
 * demand a certainty about one line the post itself does not give.
 */
const MAX_ONLINE_MISSED = 0;
const MAX_NOT_ONLINE_DROPPED = 1;

interface ClassificationCase {
  link: string;
  timestamp: string;
  content: string;
  /** The label: true when the post states an online format, so the pipeline should skip it */
  statesOnline: boolean;
}

function loadCases(): ClassificationCase[] {
  const cases = JSON.parse(fs.readFileSync(CASES_FILE, 'utf8')) as ClassificationCase[];
  const seen = new Set<string>();
  for (const c of cases) {
    if (typeof c.link !== 'string' || typeof c.content !== 'string' || typeof c.statesOnline !== 'boolean') {
      throw new Error(`Malformed case in ${CASES_FILE}: ${JSON.stringify(c).slice(0, 120)}`);
    }
    if (seen.has(c.link)) {
      throw new Error(`Duplicate case in ${CASES_FILE}: ${c.link}`);
    }
    seen.add(c.link);
  }
  // Both floors are counts of misses, so a kind with no case would pass its
  // floor vacuously. The other model evals' MIN_FIXTURES does not apply: it
  // exists so two configurations can be compared on their figures, and this
  // eval is a pass or fail on named cases, not a measurement to compare.
  const online = cases.filter((c) => c.statesOnline).length;
  if (online === 0 || online === cases.length) {
    throw new Error(
      `${CASES_FILE} holds ${online} case(s) stating an online format and ${cases.length - online} stating none; ` +
        'both kinds are needed, or a floor passes with nothing behind it.'
    );
  }
  return cases;
}

async function main(): Promise<void> {
  dotenv.config();
  const config = parseArgs();
  const cases = loadCases();

  const logger = new Logger(false);
  const cache = new Cache(logger, buildCacheVariant(config), path.join(fixturesDir(), 'cache'));
  const client = new CountingClient(logger);

  const linkOf = (c: ClassificationCase): string => runLink(c.link, [c.content]);
  const events: DigestEvent[] = cases.map((c) => ({
    message: { timestamp: new Date(c.timestamp), content: c.content, link: linkOf(c), originId: c.link },
  }));
  // The skip is what the eval scores, so it is on whatever the configuration says.
  config.skipOnlineEvents = true;
  const kept = new Set(
    (await classifyEventTypes(events, config, client, cache, [], logger)).map((event) => event.message.link)
  );

  const threshold = config.minEventClassificationConfidence;
  const answeredOnline = (c: ClassificationCase): boolean => {
    const verdict = cache.getEventTypeCache(linkOf(c));
    return verdict !== undefined && verdict.type === AttendanceMode.ONLINE && verdict.confidence >= threshold;
  };

  // A post stating no online format is right only when the step keeps it: an
  // offline answer below the threshold drops it as surely as an online one.
  // A post stating an online format is right only when it is dropped *as
  // online*, not merely dropped for a low confidence.
  const online = cases.filter((c) => c.statesOnline);
  const notOnline = cases.filter((c) => !c.statesOnline);
  const onlineMissed = online.filter((c) => !answeredOnline(c));
  const notOnlineDropped = notOnline.filter((c) => !kept.has(linkOf(c)));

  console.log(`\nEvent type classification — ${cases.length} cases (${online.length} online, ${notOnline.length} not)`);
  console.log(`  model: ${GPT_MODEL}`);
  console.log(`  reasoning effort: ${getStepReasoningEffort(config, 'eventClassification')}`);
  console.log(`  threshold: ${threshold}`);
  console.log(`  online skipped: ${formatRatio(online.length - onlineMissed.length, online.length)}`);
  console.log(`  not online kept: ${formatRatio(notOnline.length - notOnlineDropped.length, notOnline.length)}`);
  console.log(`  model calls: ${client.calls}`);
  for (const c of [...onlineMissed, ...notOnlineDropped]) {
    const verdict = cache.getEventTypeCache(linkOf(c));
    const answer = verdict ? `${verdict.type} ${verdict.confidence}` : 'no answer';
    console.log(
      `  wrong: ${c.link} (${c.statesOnline ? 'states online' : 'states no online format'}; answered ${answer})`
    );
  }

  if (onlineMissed.length > MAX_ONLINE_MISSED || notOnlineDropped.length > MAX_NOT_ONLINE_DROPPED) {
    throw new Error(
      `Below the floor: ${onlineMissed.length} online case(s) not skipped (at most ${MAX_ONLINE_MISSED}), ` +
        `${notOnlineDropped.length} case(s) stating no online format dropped (at most ${MAX_NOT_ONLINE_DROPPED}).`
    );
  }
}

runEval(main);
