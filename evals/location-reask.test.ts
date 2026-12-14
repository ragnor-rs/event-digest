import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import { buildCacheVariant } from '../src/cache-variant';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { Cache } from '../src/data/cache';
import { AttendanceMode, DigestEvent, EventLocation } from '../src/domain/entities';
import { IAIClient } from '../src/domain/interfaces';
import { filterByLocation } from '../src/domain/services/location-matcher';
import { Logger } from '../src/shared/logger';
import { DebugLocationFilteringEntry } from '../src/shared/types';

/** Step 7 logs its own summary; the test reads what it asked and what it kept. */
class SilentLogger extends Logger {
  log(): void {}
}

function event(link: string, content: string): DigestEvent {
  return {
    message: { timestamp: new Date(2026, 11, 1, 9), content, link, originId: link },
    event_type_classification: { type: AttendanceMode.OFFLINE, confidence: 1 },
  };
}

const TBILISI = event('https://t.me/example/1', 'Concert at Fabrika');
const BATUMI = event('https://t.me/example/2', 'Open mic in Batumi');
const SILENT = event('https://t.me/example/3', 'Online quiz, link in bio');
const EVENTS = [TBILISI, BATUMI, SILENT];
const LOCATIONS = ['Tbilisi'];

interface Run {
  prompts: string[];
  kept: string[];
  debug: DebugLocationFilteringEntry[];
  /** What the store holds per event after the run; `undefined` is "nothing cached". */
  cached: Map<string, EventLocation | null | undefined>;
}

/**
 * Runs step 7 over the three events, Tbilisi the only configured location, with
 * the given replies in order. A call past the last scripted reply fails the
 * test: the step is allowed two askings and no more.
 */
async function run(replies: Array<string | undefined>): Promise<Run> {
  const prompts: string[] = [];
  const client: IAIClient = {
    call: async (prompt) => {
      assert.ok(prompts.length < replies.length, 'the step asked more often than the test scripted');
      prompts.push(prompt);
      return replies[prompts.length - 1];
    },
  };
  // The options the readings below rest on are stated, not inherited: a
  // placeless event is kept, and the three events fit one batch.
  const config = {
    ...DEFAULT_CONFIG,
    locationFilter: LOCATIONS,
    includeEventsWithoutLocation: true,
    locationExtractionBatchSize: 16,
  } as unknown as Config;
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'location-reask-'));
  try {
    const logger = new SilentLogger(false);
    const cache = new Cache(logger, buildCacheVariant(config), cacheDir);
    const debug: DebugLocationFilteringEntry[] = [];
    const kept = await filterByLocation(EVENTS, config, client, cache, debug, logger);
    return {
      prompts,
      kept: kept.map((e) => e.message.link).sort(),
      debug,
      cached: new Map(
        EVENTS.map((e) => [e.message.link, cache.getEventLocationCache(e.message.link, LOCATIONS, e.message.source)])
      ),
    };
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

/** Every event handed to the step has exactly one debug entry, whichever asking answered it. */
function assertOneEntryEach(debug: DebugLocationFilteringEntry[]): void {
  assert.deepEqual(debug.map((d) => d.message.link).sort(), EVENTS.map((e) => e.message.link).sort());
}

const FIRST_ASKED = '1|Fabrika|Egnate Ninoshvili St 8|0|0.95';
const KEPT_WITHOUT_BATUMI = [TBILISI.message.link, SILENT.message.link].sort();

/**
 * A reply line step 7 cannot use is not the model saying "this post names no
 * place". Read as that, the event is kept, because a placeless event survives
 * under `includeEventsWithoutLocation` — which is how an event in Batumi stays
 * in a digest limited to Tbilisi. The model eval cannot hold the step to this:
 * the model drops or garbles a line only now and then. So the readings are
 * pinned here, with the replies scripted.
 */
test('step 7 asks again for the events a reply left without a usable line', async () => {
  // The Batumi line names location 1, which a one-entry list does not hold; the third line is missing.
  const first = `${FIRST_ASKED}\n2|unknown|Batumi|1|0.95`;
  const { prompts, kept, debug, cached } = await run([first, '1|unknown|Batumi|-1|0.95\n2|unknown|unknown|-1|0.0']);

  assert.equal(prompts.length, 2, 'one more call, for the unanswered events only');
  assert.ok(!prompts[1].includes(TBILISI.message.content), 'the answered event is not asked again');
  assert.ok(prompts[1].includes(BATUMI.message.content) && prompts[1].includes(SILENT.message.content));
  assert.deepEqual(kept, KEPT_WITHOUT_BATUMI, 'the Batumi event is discarded as outside; the placeless post is kept');

  assertOneEntryEach(debug);
  const entry = (e: DigestEvent): DebugLocationFilteringEntry | undefined =>
    debug.find((d) => d.message.link === e.message.link);
  assert.equal(entry(BATUMI)?.discard_reason, 'outside configured locations');
  assert.equal(entry(BATUMI)?.first_ai_response, first, 'a twice-asked event records the reply that failed it');
  assert.equal(entry(TBILISI)?.first_ai_response, undefined, 'an event answered at once records no first reply');

  assert.equal(cached.get(BATUMI.message.link)?.address, 'Batumi');
  assert.equal(cached.get(SILENT.message.link), null, 'the model said "no place", and that is what is stored');
});

test('step 7 asks again once, then stores a still-missing line as no place', async () => {
  const { prompts, kept, debug, cached } = await run([FIRST_ASKED, '1|unknown|Batumi|-1|0.95']);

  assert.equal(prompts.length, 2, 'the second asking is the last');
  assert.deepEqual(kept, KEPT_WITHOUT_BATUMI);
  assertOneEntryEach(debug);
  assert.equal(cached.get(SILENT.message.link), null, 'a second miss is cached, so the next run does not ask again');
});

test('step 7 asks again after an empty reply, and caches nothing when the second is empty too', async () => {
  const answered = await run([undefined, `${FIRST_ASKED}\n2|unknown|Batumi|-1|0.95\n3|unknown|unknown|-1|0.0`]);
  assert.equal(answered.prompts.length, 2);
  assert.equal(answered.prompts[1], answered.prompts[0], 'the whole batch is asked again, unchanged');
  assert.deepEqual(answered.kept, KEPT_WITHOUT_BATUMI);
  assertOneEntryEach(answered.debug);

  const silent = await run([undefined, undefined]);
  assert.equal(silent.prompts.length, 2, 'two empty replies end the asking');
  assertOneEntryEach(silent.debug);
  assert.deepEqual(
    [...silent.cached.values()],
    [undefined, undefined, undefined],
    'a reply that never came is not stored as an answer, so the next run asks'
  );
});
