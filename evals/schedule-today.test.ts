import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import { buildCacheVariant } from '../src/cache-variant';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { Cache } from '../src/data/cache';
import { AttendanceMode } from '../src/domain/entities';
import { IAIClient } from '../src/domain/interfaces';
import { filterBySchedule } from '../src/domain/services/schedule-matcher';
import { Logger } from '../src/shared/logger';

/** Step 6 logs its own summary; the test reads the prompt instead. */
class SilentLogger extends Logger {
  log(): void {}
}

/**
 * The schedule eval (`evals/model/schedule-extraction.ts`) pins each fixture's
 * labels to the day it was taken by handing step 6 that day as "today". This is
 * the half of that guarantee that costs nothing to check: the prompt names the
 * day it is given, not the clock's. Were it the clock's again, a fixture reading
 * "tomorrow at 19:00" would score differently on every day the eval runs, and
 * no figure the eval printed would show it.
 */
test('step 6 names the day it is given as today, not the current date', async () => {
  const prompts: string[] = [];
  const client: IAIClient = {
    call: async (prompt) => {
      prompts.push(prompt);
      return '1: 15 Mar 2024 19:00';
    },
  };
  const config = DEFAULT_CONFIG as unknown as Config;
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-today-'));
  try {
    const logger = new SilentLogger(false);
    const cache = new Cache(logger, buildCacheVariant(config), cacheDir);
    const today = new Date(2024, 2, 14, 12);
    const event = {
      message: {
        timestamp: new Date(2024, 2, 14, 9),
        content: 'Concert tomorrow at 19:00',
        link: 'https://t.me/example/1',
        originId: 'https://t.me/example/1',
      },
      event_type_classification: { type: AttendanceMode.OFFLINE, confidence: 1 },
    };

    await filterBySchedule([event], config, client, cache, [], logger, today);

    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].includes(`Today's date is ${today.toDateString()}.`), 'the prompt names the given day');
    assert.ok(!prompts[0].includes(new Date().toDateString()), "the prompt does not name the clock's day");
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
