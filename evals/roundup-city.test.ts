import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';

import { buildCacheVariant } from '../src/cache-variant';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { Cache } from '../src/data/cache';
import { AttendanceMode, DigestEvent, SourceMessage } from '../src/domain/entities';
import { IAIClient } from '../src/domain/interfaces';
import { splitEventDigests } from '../src/domain/services/digest-splitter';
import { classifyEventTypes } from '../src/domain/services/event-classifier';
import { detectEventAnnouncements } from '../src/domain/services/event-detector';
import { filterByLocation } from '../src/domain/services/location-matcher';
import { filterBySchedule } from '../src/domain/services/schedule-matcher';
import { Logger } from '../src/shared/logger';

/** The steps log their own summaries; the test reads what they were asked and what they produced. */
class SilentLogger extends Logger {
  log(): void {}
}

const SOURCE = 'Грузия: куда пойти';

function post(link: string, content: string): SourceMessage {
  return { timestamp: new Date(2026, 11, 1, 9), content, link, originId: link, source: SOURCE };
}

/**
 * Two roundups of the shape that loses a city: it is written once, in a heading,
 * and no entry repeats it. The second covers two cities under two headings. The
 * texts are made up and the venues are not real ones. The price line holds the
 * sequences a replacement string would read as patterns.
 */
const KUTAISI_HEADING = 'Новогодняя ночь в Кутаиси: куда пойти';
const PRICE_LINE = "Вход: $$ или $& и $'";
const KUTAISI = post(
  'https://t.me/example/10',
  `${KUTAISI_HEADING}\n${PRICE_LINE}\n\n🛗 Sky Lounge\n⏰ 20:30\n\n🛗 Old Garden\n⏰ 22:00\n\n🛗 Pier Seven\n⏰ 23:00`
);
const TBILISI_HEADING = 'А эти концерты пройдут в Тбилиси';
const TWO_CITIES = post(
  'https://t.me/example/11',
  `Концерты зимы в Кутаиси\n\n🎵 Хор\n5 декабря в 17:00 | Music Hall\n\n${TBILISI_HEADING}\n\n🎵 Оркестр\n6 декабря в 19:30 | Arena\n\n🎵 Джаз\n7 декабря в 21:00 | Cellar`
);
const PLAIN = post('https://t.me/example/12', 'Концерт в субботу в 19:00, Fabrika');

const KUTAISI_EVENTS = [
  '31 декабря 2026, 20:30 — Sky Lounge.',
  '31 декабря 2026, 22:00 — Old Garden.',
  '31 декабря 2026, 23:00 — Pier Seven.',
];
const TWO_CITIES_EVENTS = [
  '5 декабря 2026, 17:00 — Хор. Music Hall.',
  '6 декабря 2026, 19:30 — Оркестр. Arena.',
  '7 декабря 2026, 21:00 — Джаз. Cellar.',
];
const SPLIT_REPLY = [
  ...KUTAISI_EVENTS.flatMap((event) => ['1|event', event]),
  ...TWO_CITIES_EVENTS.flatMap((event) => ['2|event', event]),
].join('\n');

/** Seven messages leave step 3: three events from each roundup, then the plain post. */
const NUMBERS = [1, 2, 3, 4, 5, 6, 7];
const DETECTION_REPLY = NUMBERS.map((n) => `${n}:0.95`).join('\n');
const CLASSIFICATION_REPLY = NUMBERS.map((n) => `${n}:0:0.95`).join('\n');
// A day and no time: such an event is not held to the weekly timeslots.
const SCHEDULE_REPLY = NUMBERS.map((n) => `${n}: 20 Dec 2026 unknown`).join('\n');
/** Step 7 asks in three batches: the whole post, then each roundup's three events. */
const LOCATION_REPLIES = [
  '1|Fabrika|unknown|0|0.9',
  ...[1, 2].map(() => [1, 2, 3].map((n) => `${n}|unknown|unknown|0|0.9`).join('\n')),
];
const NOW = new Date(2026, 11, 1, 12);

/**
 * A prompt of the test's own, so that what is read below is what the code put
 * in `{{MESSAGES}}` and none of it is the default prompt's wording, which
 * quotes the marker lines as examples.
 */
const PROMPT = 'WANTED:\n{{LOCATIONS}}\n\nMESSAGES:\n{{MESSAGES}}';

const CONFIG = {
  ...DEFAULT_CONFIG,
  locationFilter: ['Tbilisi'],
  locationExtractionPrompt: PROMPT,
  splitEventDigests: true,
  skipOnlineEvents: true,
  includeEventsWithoutTime: true,
  includeEventsWithoutLocation: true,
  digestSplittingBatchSize: 3,
  eventDetectionBatchSize: 16,
  eventClassificationBatchSize: 16,
  scheduleExtractionBatchSize: 16,
  locationExtractionBatchSize: 16,
} as unknown as Config;

const cacheDirs: string[] = [];
after(() => {
  for (const dir of cacheDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const logger = new SilentLogger(false);

function newCache(): Cache {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roundup-city-'));
  cacheDirs.push(dir);
  return new Cache(logger, buildCacheVariant(CONFIG), dir);
}

/** A client that gives the scripted replies in order and keeps every prompt; a call past the last reply fails the test. */
function scripted(replies: string[]): { client: IAIClient; prompts: string[] } {
  const prompts: string[] = [];
  const client: IAIClient = {
    call: async (prompt) => {
      assert.ok(prompts.length < replies.length, 'a step asked more often than the test scripted');
      prompts.push(prompt);
      return replies[prompts.length - 1];
    },
  };
  return { client, prompts };
}

function asEvent(message: SourceMessage): DigestEvent {
  return { message, event_type_classification: { type: AttendanceMode.OFFLINE, confidence: 1 } };
}

/** What step 7 is expected to send for `texts`, each a message of the test's source, split from `roundup` or whole. */
function expectedPrompt(texts: string[], roundup?: SourceMessage): string {
  const printed = roundup ? `=== ROUNDUP ===\n${roundup.content}\n=== END OF ROUNDUP ===\n\n` : '';
  const marker = roundup ? '\n[from the roundup above]' : '';
  const lines = texts.map((text, idx) => `${idx + 1}. ${text}\n[posted in: ${SOURCE}]${marker}`);
  return `WANTED:\n0: Tbilisi\n\nMESSAGES:\n${printed}${lines.join('\n\n')}`;
}

/**
 * A roundup names its city in a heading, and the event split out of it is a
 * date, a name and a venue. Read alone, step 7 places such a venue in the only
 * configured location, so an event in another city stays in the digest. The
 * model eval measures whether the model then reads the heading; what is pinned
 * here, at no cost, is that the heading reaches it — through the steps that
 * stand between the split and the matching, each of which hands on the message
 * it was given and could as easily hand on a copy without the roundup.
 */
test('an event split from a roundup reaches location matching with the roundup that states its city', async () => {
  const cache = newCache();
  const { client, prompts } = scripted([
    SPLIT_REPLY,
    DETECTION_REPLY,
    CLASSIFICATION_REPLY,
    SCHEDULE_REPLY,
    ...LOCATION_REPLIES,
  ]);

  const messages = await splitEventDigests([KUTAISI, TWO_CITIES, PLAIN], CONFIG, client, cache, [], logger);
  assert.deepEqual(
    messages.map((m) => m.roundup),
    [...[KUTAISI, KUTAISI, KUTAISI, TWO_CITIES, TWO_CITIES, TWO_CITIES].map((p) => p.content), undefined],
    'a fragment carries the post it was split from; a whole post carries none'
  );

  const detected = await detectEventAnnouncements(messages, CONFIG, client, cache, [], logger);
  const classified = await classifyEventTypes(detected, CONFIG, client, cache, [], logger);
  const scheduled = await filterBySchedule(classified, CONFIG, client, cache, [], logger, NOW);
  assert.equal(scheduled.length, 7, 'every message is still an event when step 7 is reached');
  const located = await filterByLocation(scheduled, CONFIG, client, cache, [], logger);
  assert.deepEqual(
    located.map((e) => e.message.link),
    messages.map((m) => m.link),
    'the events come back in the order they went in, though the whole post was asked about first'
  );

  assert.equal(prompts.length, 7, 'one call for each of steps 3 to 6, then three for step 7');
  assert.deepEqual(
    prompts.slice(4),
    [
      expectedPrompt([PLAIN.content]),
      expectedPrompt(KUTAISI_EVENTS, KUTAISI),
      expectedPrompt(TWO_CITIES_EVENTS, TWO_CITIES),
    ],
    'whole posts are asked about with no roundup; each roundup is printed once, whole and with its lines as posted, ' +
      'before its own events and no others — so an entry stands under its own heading, no other roundup is there ' +
      'to take a city from, and a "$&" in a post is text, not a pattern'
  );
});

test('a batch with no split event is asked exactly as before', async () => {
  const { client, prompts } = scripted(['1|Fabrika|unknown|0|0.95']);
  await filterByLocation([asEvent(PLAIN)], CONFIG, client, newCache(), [], logger);

  assert.deepEqual(prompts, [expectedPrompt([PLAIN.content])]);
});

/**
 * The model is shown the roundup, so an answer given without it is not the
 * answer with it. The default prompt's own change separates the two; under a
 * custom prompt nothing else would, and every fragment would keep the answer it
 * got with no heading to read.
 */
test('step 7 does not serve a fragment the answer it was given before its roundup was shown', async () => {
  const cache = newCache();
  const { client, prompts } = scripted(['1|Sky Lounge|unknown|0|0.9', '1|Sky Lounge|Кутаиси|-1|0.9']);
  const fragment: SourceMessage = { ...post(`${KUTAISI.link}#1`, '31 декабря 2026, 20:30 — Sky Lounge.') };

  const before = await filterByLocation([asEvent(fragment)], CONFIG, client, cache, [], logger);
  assert.equal(before.length, 1, 'with no roundup the venue is placed in the only configured location');

  const shown = { ...fragment, roundup: KUTAISI.content };
  const withRoundup = await filterByLocation([asEvent(shown)], CONFIG, client, cache, [], logger);
  assert.equal(prompts.length, 2, 'the fragment is asked about again once its roundup is shown');
  assert.equal(withRoundup.length, 0, 'and the new answer, outside Tbilisi, is the one applied');

  await filterByLocation([asEvent(shown)], CONFIG, client, cache, [], logger);
  assert.equal(prompts.length, 2, 'the answer given with the roundup is then served from the store');
});
