import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import { buildCacheVariant } from '../src/cache-variant';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { Cache } from '../src/data/cache';
import { AttendanceMode, DigestEvent } from '../src/domain/entities';
import { IAIClient } from '../src/domain/interfaces';
import { filterByLocation } from '../src/domain/services/location-matcher';
import { Logger } from '../src/shared/logger';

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

/** Runs step 7 over the three events with Tbilisi the only configured location and the given replies, in order. */
async function run(replies: string[]): Promise<{ prompts: string[]; kept: string[] }> {
  const prompts: string[] = [];
  const client: IAIClient = {
    call: async (prompt) => {
      prompts.push(prompt);
      return replies[prompts.length - 1];
    },
  };
  const config = { ...DEFAULT_CONFIG, locationFilter: ['Tbilisi'] } as unknown as Config;
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'location-reask-'));
  try {
    const logger = new SilentLogger(false);
    const cache = new Cache(logger, buildCacheVariant(config), cacheDir);
    const kept = await filterByLocation([TBILISI, BATUMI, SILENT], config, client, cache, [], logger);
    return { prompts, kept: kept.map((e) => e.message.link) };
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

/**
 * A reply line step 7 cannot use is not the model saying "this post names no
 * place". Read as that, the event is kept, because a placeless event survives
 * under `includeEventsWithoutLocation` — which is how an event in Batumi stays
 * in a digest limited to Tbilisi. The model eval cannot hold the step to this:
 * the model drops or garbles a line only now and then. So the two readings are
 * pinned here, with the replies scripted.
 */
test('step 7 asks again for the events a reply left without a usable line', async () => {
  const { prompts, kept } = await run([
    // The Batumi line names location 1, which a one-entry list does not hold; the third line is missing.
    '1|Fabrika|Egnate Ninoshvili St 8|0|0.95\n2|unknown|Batumi|1|0.95',
    '1|unknown|Batumi|-1|0.95\n2|unknown|unknown|-1|0.0',
  ]);

  assert.equal(prompts.length, 2, 'one more call, for the unanswered events only');
  assert.ok(!prompts[1].includes(TBILISI.message.content), 'the answered event is not asked again');
  assert.ok(prompts[1].includes(BATUMI.message.content) && prompts[1].includes(SILENT.message.content));
  assert.deepEqual(
    kept.sort(),
    [TBILISI.message.link, SILENT.message.link].sort(),
    'the Batumi event is discarded as outside, and the post naming no place is kept'
  );
});

test('step 7 asks again once, then reads a still-missing line as no place', async () => {
  const { prompts, kept } = await run(['1|Fabrika|Egnate Ninoshvili St 8|0|0.95', '1|unknown|Batumi|-1|0.95']);

  assert.equal(prompts.length, 2, 'the second asking is the last');
  assert.deepEqual(kept.sort(), [TBILISI.message.link, SILENT.message.link].sort());
});
