/**
 * Seeds the digest-recall window from the messages a past pipeline run already
 * fetched, so the eval runs over real input without connecting to Telegram.
 *
 * Every message the pipeline's `telegram_messages` store holds that was posted
 * between `--since` and `--until` is copied into the window, and the window's
 * `now` is set to `--until`: the run is judged as if it happened at the end of
 * the window, which is when a digest over those messages would have been sent.
 *
 * `source` is the channel's title as the pipeline's entity file holds it, which
 * is what the pipeline stamps on a message and step 7 reads as its last-resort
 * city hint. Where the file holds no title for a message's channel, the handle
 * the store files it under stands in, as it does in the pipeline; a private
 * `c/<id>` source has neither.
 *
 * The wanted list is written empty. It is the owner's: read the window and list
 * the events they would want, by the post that announces each — with
 * `contains` naming a phrase of the entry where the post is a roundup.
 *
 * Refuses to overwrite an existing window, which holds that hand-kept list.
 *
 * Usage: npm run eval:recall:seed -- --since <YYYY-MM-DD> [--until <ISO instant>] [--from <pipeline cache dir>]
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import dotenv from 'dotenv';

import { DIGEST_WINDOW_FILE, DigestWindow, fixturesDir, WindowMessage } from './fixtures';
import { argValue, CachedMessage, cacheDirArg, readStore, runSeed, seedTarget, sourceTitles } from './seed';

/** An instant from an option, failing on one that does not parse. */
function instantArg(name: string, value: string | undefined): Date {
  const date = new Date(value ?? '');
  if (value === undefined || Number.isNaN(date.getTime())) {
    throw new Error(`${name} must be a date or an ISO instant, not ${value}`);
  }
  return date;
}

/** The handle in a store key such as `channel:itafishatbs:50`, or undefined for a private `c/<id>` source. */
function handleOf(key: string): string | undefined {
  const handle = key.split(':')[1];
  return handle === undefined || handle.startsWith('c/') ? undefined : handle;
}

function main(): void {
  dotenv.config();
  const cacheDir = cacheDirArg();
  const since = instantArg('--since', argValue('--since'));
  const store = readStore<Record<string, CachedMessage[]>>(cacheDir, 'telegram_messages');
  const latest = Math.max(...Object.values(store).flatMap((ms) => ms.map((m) => new Date(m.timestamp).getTime())));
  const until = argValue('--until') === undefined ? new Date(latest) : instantArg('--until', argValue('--until'));
  if (since >= until) {
    throw new Error(`--since (${since.toISOString()}) is not before --until (${until.toISOString()})`);
  }
  const outFile = seedTarget(path.join(fixturesDir(), DIGEST_WINDOW_FILE));

  const titleOf = sourceTitles(cacheDir);
  const byLink = new Map<string, WindowMessage>();
  for (const [key, messages] of Object.entries(store)) {
    for (const m of messages) {
      const posted = new Date(m.timestamp);
      if (posted < since || posted > until || byLink.has(m.link)) continue;
      byLink.set(m.link, {
        link: m.link,
        timestamp: m.timestamp,
        content: m.content,
        source: titleOf(m.link) ?? handleOf(key),
      });
    }
  }
  if (byLink.size === 0) {
    throw new Error(`No cached message was posted between ${since.toISOString()} and ${until.toISOString()}`);
  }

  const window: DigestWindow = {
    now: until.toISOString(),
    messages: [...byLink.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
    wanted: [],
  };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(window, null, 2) + '\n');
  console.log(
    `Seeded a window of ${byLink.size} messages, as of ${window.now}, into ${outFile}. ` +
      'Its wanted list is empty: list the events the owner wants before running the eval.'
  );
}

runSeed(main);
