import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import { buildCacheVariant } from '../src/cache-variant';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { Cache } from '../src/data/cache';
import { TelegramClient } from '../src/data/telegram-client';
import { SourceMessage } from '../src/domain/entities';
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
function world(script: Script, entry: 'absent' | 'untitled' | 'titled'): World {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-title-'));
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
        const messages = await client.fetchMessages([], [HANDLE], 200, 50);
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
