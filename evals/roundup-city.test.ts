import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import { buildCacheVariant } from '../src/cache-variant';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { Cache } from '../src/data/cache';
import { AttendanceMode, DigestEvent, SourceMessage } from '../src/domain/entities';
import { IAIClient } from '../src/domain/interfaces';
import { splitEventDigests } from '../src/domain/services/digest-splitter';
import { filterByLocation } from '../src/domain/services/location-matcher';
import { Logger } from '../src/shared/logger';

/** Both steps log their own summaries; the test reads what they were asked and what they produced. */
class SilentLogger extends Logger {
  log(): void {}
}

function post(link: string, content: string): SourceMessage {
  return { timestamp: new Date(2026, 11, 20, 9), content, link, originId: link, source: 'Грузия: куда пойти' };
}

/**
 * Two roundups of the shape that loses a city: it is written once, in a heading,
 * and no entry repeats it. The second covers two cities under two headings. The
 * texts are made up; the venues are not real ones.
 */
const KUTAISI_HEADING = 'Новогодняя ночь в Кутаиси: куда пойти';
const KUTAISI = post(
  'https://t.me/example/10',
  `${KUTAISI_HEADING}\n\n🛗 Sky Lounge\n⏰ 20:30\n\n🛗 Old Garden\n⏰ 22:00\n\n🛗 Pier Seven\n⏰ 23:00`
);
const TWO_CITY_HEADING = 'А эти концерты пройдут в Тбилиси';
const TWO_CITIES = post(
  'https://t.me/example/11',
  `Концерты зимы в Кутаиси\n\n🎵 Хор\n5 декабря в 17:00 | Music Hall\n\n${TWO_CITY_HEADING}\n\n🎵 Оркестр\n6 декабря в 19:30 | Arena\n\n🎵 Джаз\n7 декабря в 21:00 | Cellar`
);
const PLAIN = post('https://t.me/example/12', 'Концерт в субботу в 19:00, Fabrika');

const SPLIT_REPLY = [
  '1|event',
  '31 декабря 2026, 20:30 — Sky Lounge.',
  '1|event',
  '31 декабря 2026, 22:00 — Old Garden.',
  '1|event',
  '31 декабря 2026, 23:00 — Pier Seven.',
  '2|event',
  '5 декабря 2026, 17:00 — Хор. Music Hall.',
  '2|event',
  '6 декабря 2026, 19:30 — Оркестр. Arena.',
  '2|event',
  '7 декабря 2026, 21:00 — Джаз. Cellar.',
].join('\n');

/** One reply line per message, in the order step 7 numbers them: the Kutaisi events outside, the rest in Tbilisi. */
const LOCATION_REPLY = [
  '1|Sky Lounge|Кутаиси|-1|0.9',
  '2|Old Garden|Кутаиси|-1|0.9',
  '3|Pier Seven|Кутаиси|-1|0.9',
  '4|Music Hall|Кутаиси|-1|0.9',
  '5|Arena|unknown|0|0.9',
  '6|Cellar|unknown|0|0.9',
  '7|Fabrika|unknown|0|0.95',
].join('\n');

interface Run {
  messages: SourceMessage[];
  /** The one prompt step 7 sent */
  prompt: string;
  kept: string[];
}

/** Splits `posts` (step 3) and hands every resulting message to location matching (step 7), both with scripted replies. */
async function run(posts: SourceMessage[], splitReply: string, locationReply: string): Promise<Run> {
  const config = {
    ...DEFAULT_CONFIG,
    locationFilter: ['Tbilisi'],
    splitEventDigests: true,
    digestSplittingBatchSize: 3,
    locationExtractionBatchSize: 16,
  } as unknown as Config;
  const scripted = (reply: string, prompts: string[]): IAIClient => ({
    call: async (prompt) => {
      assert.equal(prompts.length, 0, 'one call is all the test scripted');
      prompts.push(prompt);
      return reply;
    },
  });
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roundup-city-'));
  try {
    const logger = new SilentLogger(false);
    const cache = new Cache(logger, buildCacheVariant(config), cacheDir);
    const messages = await splitEventDigests(posts, config, scripted(splitReply, []), cache, [], logger);
    const events: DigestEvent[] = messages.map((message) => ({
      message,
      event_type_classification: { type: AttendanceMode.OFFLINE, confidence: 1 },
    }));
    const prompts: string[] = [];
    const kept = await filterByLocation(events, config, scripted(locationReply, prompts), cache, [], logger);
    return { messages, prompt: prompts[0] ?? '', kept: kept.map((e) => e.message.link) };
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

/** How many times `needle` stands in `text`. */
function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** The lines step 7's prompt printed for the message whose text is `content`: the message, then its bracketed lines. */
function messageBlock(prompt: string, content: string): string {
  const start = prompt.indexOf(content);
  assert.notEqual(start, -1, `the prompt holds "${content}"`);
  const end = prompt.indexOf('\n\n', start);
  return prompt.slice(start, end === -1 ? undefined : end);
}

/**
 * A roundup names its city in a heading, and the event split out of it is a
 * date, a name and a venue. Read alone, step 7 places such a venue in the only
 * configured location, so an event in another city stays in the digest. The
 * model eval measures whether the model then reads the heading; what is pinned
 * here, at no cost, is that the heading reaches it at all.
 */
test('an event split from a roundup reaches location matching with the roundup that states its city', async () => {
  const { messages, prompt, kept } = await run([KUTAISI, TWO_CITIES, PLAIN], SPLIT_REPLY, LOCATION_REPLY);

  assert.equal(messages.length, 7, 'three events from each roundup, and the plain post');
  assert.deepEqual(
    messages.map((m) => m.roundup),
    [
      KUTAISI.content,
      KUTAISI.content,
      KUTAISI.content,
      TWO_CITIES.content,
      TWO_CITIES.content,
      TWO_CITIES.content,
      undefined,
    ],
    'a fragment carries the post it was split from; a whole post carries none'
  );

  assert.ok(messageBlock(prompt, 'Sky Lounge.').includes('[from roundup R1]'));
  assert.ok(
    messageBlock(prompt, 'Pier Seven.').includes('[from roundup R1]'),
    'fragments of one roundup share its label'
  );
  assert.ok(messageBlock(prompt, 'Оркестр. Arena.').includes('[from roundup R2]'), 'a second roundup has its own');
  assert.ok(!messageBlock(prompt, PLAIN.content).includes('[from roundup'), 'a whole post points at no roundup');

  assert.equal(occurrences(prompt, KUTAISI_HEADING), 1, 'the roundup is printed once, not once per fragment');
  assert.equal(occurrences(prompt, TWO_CITY_HEADING), 1);
  const second = prompt.slice(prompt.indexOf('=== ROUNDUP R2 ===\n'));
  assert.ok(
    second.indexOf('Music Hall') < second.indexOf(TWO_CITY_HEADING) &&
      second.indexOf(TWO_CITY_HEADING) < second.indexOf('| Arena'),
    'the roundup keeps its lines in order, so each entry still stands under its own heading'
  );
  assert.ok(prompt.indexOf(KUTAISI_HEADING) > prompt.indexOf(PLAIN.content), 'roundups follow the messages');

  assert.deepEqual(
    kept,
    [`${TWO_CITIES.link}#2`, `${TWO_CITIES.link}#3`, PLAIN.link],
    'the events the model placed outside Tbilisi are dropped, the Tbilisi block and the plain post are kept'
  );
});

test('a batch with no split event is asked exactly as before', async () => {
  const { prompt } = await run([PLAIN], '1|single', '1|Fabrika|unknown|0|0.95');

  assert.ok(!prompt.includes('END OF ROUNDUP'), 'no roundup section is printed');
  assert.ok(!messageBlock(prompt, PLAIN.content).includes('[from roundup'));
});
