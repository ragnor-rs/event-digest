import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';

import { buildCacheVariant } from '../src/cache-variant';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { Cache } from '../src/data/cache';
import { TelegramClient } from '../src/data/telegram-client';
import { AttendanceMode, DigestEvent, SourceMessage } from '../src/domain/entities';
import { IAIClient } from '../src/domain/interfaces';
import { filterByLocation } from '../src/domain/services/location-matcher';
import { Logger } from '../src/shared/logger';

/**
 * A message's `source` is what step 7 shows the model as "[posted in: ...]",
 * and it is worth something only as the channel's title: "@events_ge" names no
 * city, "Батуми АФИША" does. These tests pin that a channel configured by its
 * handle keeps its title on the runs where the handle is read back from the
 * entity file instead of being resolved — which is every run after the first.
 *
 * Telegram is scripted: the client under test is the real one, with the GramJS
 * client inside it replaced, so no network is touched and no credentials are
 * needed.
 */
class SilentLogger extends Logger {
  log(): void {}
  error(): void {}
}

const HANDLE = '@batumi_events';
const TITLE = 'Батуми АФИША';
const CHANNEL_ID = '1897652396';

interface Post {
  id: number;
  text: string;
}

interface Script {
  /** Posts each fetch returns, in order; a fetch past the last one returns none. `'fail'` makes that fetch throw. */
  fetches: Array<Post[] | 'fail'>;
  /** The title Telegram holds for the channel. */
  title: string;
  /** Makes a read of the channel by id throw, as a flood wait or a dropped connection would. */
  titleReadFails?: boolean;
}

interface Calls {
  /** Every argument `getEntity` was called with: a string is a username resolve, anything else a read by id. */
  getEntity: unknown[];
  getMessages: number;
}

/** Stands in for the GramJS client: the two calls a fetch makes, answered from the script. */
function fakeTelegram(script: Script, calls: Calls): unknown {
  return {
    getEntity: async (what: unknown) => {
      calls.getEntity.push(what);
      if (script.titleReadFails && typeof what !== 'string') throw new Error('scripted title read failure');
      return { id: CHANNEL_ID, accessHash: '42', title: script.title };
    },
    getMessages: async () => {
      const posts = script.fetches[calls.getMessages++] ?? [];
      if (posts === 'fail') throw new Error('scripted fetch failure');
      return posts.map((post) => ({
        id: post.id,
        message: post.text,
        date: Date.UTC(2026, 11, 1, 9) / 1000 + post.id,
        chat: { title: script.title },
      }));
    },
  };
}

/** Every directory a test made, removed when the file's tests are done. */
const worlds: string[] = [];
after(() => {
  for (const dir of worlds) fs.rmSync(dir, { recursive: true, force: true });
});

interface World {
  dir: string;
  calls: Calls;
  script: Script;
  /** One run of the digest's fetch: a fresh client over the same directory, as a new process would make. */
  fetch: () => Promise<SourceMessage[]>;
  /** What the entity file holds for the handle. */
  stored: () => { id: string; accessHash: string; title?: string } | undefined;
}

/**
 * A directory standing in for the project root, holding `.cache`, with the
 * handle either already in the entity file (as an entry written before the
 * title was kept, or with one) or absent.
 */
function world(script: Script, entry: 'absent' | 'untitled' | 'titled', kind: 'channel' | 'group' = 'channel'): World {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-title-'));
  worlds.push(dir);
  const cacheDir = path.join(dir, '.cache');
  fs.mkdirSync(cacheDir);
  const entityFile = path.join(cacheDir, 'resolved_entities.json');
  if (entry !== 'absent') {
    const stored = { id: CHANNEL_ID, accessHash: '42', ...(entry === 'titled' && { title: TITLE }) };
    fs.writeFileSync(entityFile, JSON.stringify({ [HANDLE.slice(1)]: stored }));
  }
  const calls: Calls = { getEntity: [], getMessages: 0 };
  // The cache wants a whole configuration for its keys; a fetch reads none of it.
  const config = {
    ...DEFAULT_CONFIG,
    groupsToParse: [],
    channelsToParse: [HANDLE],
    userInterests: [],
    weeklyTimeslots: [],
  } as Config;

  return {
    dir,
    calls,
    script,
    stored: () =>
      fs.existsSync(entityFile) ? JSON.parse(fs.readFileSync(entityFile, 'utf8'))[HANDLE.slice(1)] : undefined,
    fetch: async () => {
      const before = process.cwd();
      process.env.TELEGRAM_API_ID ??= '1';
      process.env.TELEGRAM_API_HASH ??= 'scripted';
      // The client finds its session and the entity file under the working directory.
      process.chdir(dir);
      try {
        const logger = new SilentLogger(false);
        const cache = new Cache(logger, buildCacheVariant(config), cacheDir);
        const client = new TelegramClient(cache, logger);
        (client as unknown as { client: unknown }).client = fakeTelegram(script, calls);
        const messages =
          kind === 'channel'
            ? await client.fetchMessages([], [HANDLE], 200, 50)
            : await client.fetchMessages([HANDLE], [], 200, 50);
        cache.save();
        return messages;
      } finally {
        process.chdir(before);
      }
    },
  };
}

function sources(messages: SourceMessage[]): Array<string | undefined> {
  return messages.map((message) => message.source);
}

/** The calls that read the channel by id rather than resolving its username. */
function readsById(calls: Calls): number {
  return calls.getEntity.filter((what) => typeof what !== 'string').length;
}

test('a handle already in the entity file takes its title from the posts it fetches', async () => {
  const w = world({ title: TITLE, fetches: [[{ id: 1, text: 'Quiz at Woody' }]] }, 'untitled');
  const messages = await w.fetch();

  assert.deepEqual(sources(messages), [TITLE]);
  assert.equal(w.stored()?.title, TITLE, 'the title is kept for the runs that fetch nothing');
  assert.deepEqual(w.calls.getEntity, [], 'the title rode along with the post; nothing else was asked');
});

test('the kept title labels the messages of a run that fetches nothing new', async () => {
  const w = world({ title: TITLE, fetches: [[{ id: 1, text: 'Quiz at Woody' }], []] }, 'untitled');
  await w.fetch();
  const messages = await w.fetch();

  assert.deepEqual(sources(messages), [TITLE]);
  assert.deepEqual(w.calls.getEntity, [], 'neither run resolved the username or read the channel by id');
});

test('a handle with no kept title and no new post is asked for its title by id, once', async () => {
  const w = world({ title: TITLE, fetches: [[{ id: 1, text: 'Quiz at Woody' }]] }, 'absent');
  // The first run resolves the username; drop the title it stored, leaving the
  // entry as one written before the title was kept, with a post already cached.
  await w.fetch();
  const file = path.join(w.dir, '.cache', 'resolved_entities.json');
  fs.writeFileSync(file, JSON.stringify({ [HANDLE.slice(1)]: { id: CHANNEL_ID, accessHash: '42' } }));
  w.calls.getEntity.length = 0;

  const second = await w.fetch();
  assert.deepEqual(sources(second), [TITLE]);
  assert.equal(readsById(w.calls), 1);
  assert.equal(w.calls.getEntity.length, 1, 'the username was not resolved again');
  assert.equal(w.stored()?.title, TITLE);

  const third = await w.fetch();
  assert.deepEqual(sources(third), [TITLE]);
  assert.equal(w.calls.getEntity.length, 1, 'the title is asked for once, not on every run');
});

test('a title read that fails costs the hint and nothing else, and is made again on the next run', async () => {
  const script: Script = { title: TITLE, fetches: [[{ id: 1, text: 'Quiz at Woody' }]], titleReadFails: true };
  const w = world(script, 'absent');
  await w.fetch();
  const file = path.join(w.dir, '.cache', 'resolved_entities.json');
  fs.writeFileSync(file, JSON.stringify({ [HANDLE.slice(1)]: { id: CHANNEL_ID, accessHash: '42' } }));

  const failed = await w.fetch();
  assert.equal(failed.length, 1, 'the cached post is still returned');
  assert.deepEqual(sources(failed), [HANDLE], 'with no title to be had, the config entry stands in');
  assert.equal(w.stored()?.title, undefined, 'nothing is stored for a read that gave no title');

  script.titleReadFails = false;
  const recovered = await w.fetch();
  assert.deepEqual(sources(recovered), [TITLE]);
  assert.equal(w.stored()?.title, TITLE);
});

test('a group configured by handle is labelled the same way', async () => {
  const w = world({ title: TITLE, fetches: [[{ id: 1, text: 'Quiz at Woody' }]] }, 'untitled', 'group');
  assert.deepEqual(sources(await w.fetch()), [TITLE]);
});

test('a handle resolved for the first time stores its title with its id', async () => {
  const w = world({ title: TITLE, fetches: [[]] }, 'absent');
  await w.fetch();

  assert.deepEqual(w.calls.getEntity, [HANDLE.slice(1)]);
  assert.deepEqual(w.stored(), { id: CHANNEL_ID, accessHash: '42', title: TITLE });
});

test('a renamed channel takes its new title from the next post', async () => {
  const w = world({ title: 'Batumi Afisha 2027', fetches: [[{ id: 1, text: 'Quiz at Woody' }]] }, 'titled');
  const messages = await w.fetch();

  assert.deepEqual(sources(messages), ['Batumi Afisha 2027']);
  assert.equal(w.stored()?.title, 'Batumi Afisha 2027');
});

test('messages served from the cache after a failed fetch still carry the title', async () => {
  const w = world({ title: TITLE, fetches: [[{ id: 1, text: 'Quiz at Woody' }], 'fail'] }, 'titled');
  await w.fetch();
  const messages = await w.fetch();

  assert.equal(messages.length, 1);
  assert.deepEqual(sources(messages), [TITLE]);
});

/**
 * The title reaching the prompt is not enough on its own: step 7 caches its
 * answer per message, and an answer given while the hint read "@handle" would
 * go on being served after the hint became the title. The source is therefore
 * part of the step's key, and a changed hint asks again.
 */
test('step 7 does not serve an answer given under one source to the same post under another', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-key-'));
  const config = {
    ...DEFAULT_CONFIG,
    locationFilter: ['Tbilisi'],
    includeEventsWithoutLocation: true,
  } as unknown as Config;
  const logger = new SilentLogger(false);
  const cache = new Cache(logger, buildCacheVariant(config), cacheDir);
  const post = (source: string | undefined): DigestEvent => ({
    message: {
      timestamp: new Date(2026, 11, 1, 9),
      content: 'Quiz at Woody',
      link: 'https://t.me/batumi_events/1',
      originId: 'https://t.me/c/1897652396/1',
      source,
    },
    event_type_classification: { type: AttendanceMode.OFFLINE, confidence: 1 },
  });
  const prompts: string[] = [];
  // The scripted model places the bar by the hint alone, as the real one has to.
  const client: IAIClient = {
    call: async (prompt) => {
      prompts.push(prompt);
      return prompt.includes(`[posted in: ${TITLE}]`) ? '1|Woody|unknown|-1|0.75' : '1|Woody|unknown|0|0.9';
    },
  };
  const kept = async (source: string | undefined): Promise<number> =>
    (await filterByLocation([post(source)], config, client, cache, [], logger)).length;

  try {
    assert.equal(await kept(HANDLE), 1, 'under the handle the bar is taken for a Tbilisi one');
    assert.equal(await kept(TITLE), 0, 'under the title the same post is asked again, and discarded');
    assert.equal(prompts.length, 2);
    assert.equal(await kept(TITLE), 0);
    assert.equal(await kept(HANDLE), 1);
    assert.equal(prompts.length, 2, 'each source keeps its own answer; neither is asked twice');

    assert.equal(await kept(undefined), 1);
    assert.equal(prompts.length, 3, 'a message with no source has an answer of its own');
    assert.ok(!prompts[2].includes(`[posted in: ${TITLE}]`) && !prompts[2].includes(`[posted in: ${HANDLE}]`));
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
