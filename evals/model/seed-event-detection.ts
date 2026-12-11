/**
 * Seeds the event detection fixtures from verdicts a past pipeline run already
 * cached, so labelling starts from the model's answers and is then corrected by
 * hand rather than written from nothing.
 *
 * Every message that reached step 4 has a cached verdict in the pipeline's
 * `messages` store, so that store is the pool. The sample takes as many cached
 * announcements as non-announcements, ordered by a hash of the link, which
 * spreads it across sources and makes a reseed pick the same messages.
 *
 * The seeded `event` label is the model's verdict, before any threshold. It is
 * a starting point, not ground truth: read each one and correct it by hand.
 *
 * Refuses to overwrite an existing fixtures file, which holds hand corrections.
 *
 * Usage: npm run eval:detection:seed -- [--from <pipeline cache dir>] [--per-class <n>]
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import dotenv from 'dotenv';

import { DETECTION_FIXTURES_FILE, DetectionFixture, fixturesDir } from './fixtures';

const DEFAULT_PER_CLASS = 75;

interface CachedMessage {
  timestamp: string;
  content: string;
  link: string;
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function readStore<T>(cacheDir: string, store: string): T {
  const file = path.join(cacheDir, `${store}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(`No ${store} store at ${file}; point --from at the pipeline's .cache directory`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

/** Cache keys are `<link>|ai:<variant>`; a store may hold several variants of one link. */
function linkOf(key: string): string {
  const index = key.indexOf('|');
  return index === -1 ? key : key.slice(0, index);
}

function main(): void {
  dotenv.config();
  const cacheDir = path.resolve(argValue('--from') ?? '.cache');
  const perClass = Number(argValue('--per-class') ?? DEFAULT_PER_CLASS);
  if (!Number.isInteger(perClass) || perClass < 1) {
    throw new Error(`--per-class must be a positive whole number, not ${argValue('--per-class')}`);
  }
  const outFile = path.join(fixturesDir(), DETECTION_FIXTURES_FILE);
  if (fs.existsSync(outFile)) {
    throw new Error(`${outFile} already exists and may hold hand corrections; move it aside to reseed`);
  }

  const verdicts = readStore<Record<string, boolean | { isEvent: boolean }>>(cacheDir, 'messages');
  const sources = readStore<Record<string, CachedMessage[]>>(cacheDir, 'telegram_messages');
  const splits = readStore<Record<string, string[]>>(cacheDir, 'digest_splits');

  const byLink = new Map<string, CachedMessage>();
  for (const messages of Object.values(sources)) {
    for (const message of messages) {
      byLink.set(message.link, message);
    }
  }
  // A step 3 fragment's link is `<parent>#<n>`, and its text lives in the
  // parent's split, 1-based.
  const fragments = new Map<string, string[]>();
  for (const [key, texts] of Object.entries(splits)) {
    if (texts.length > 0) {
      fragments.set(linkOf(key), texts);
    }
  }
  const lookup = (link: string): DetectionFixture | undefined => {
    const hash = link.lastIndexOf('#');
    const parent = byLink.get(hash === -1 ? link : link.slice(0, hash));
    if (!parent) return undefined;
    if (hash === -1) {
      return { link, timestamp: parent.timestamp, content: parent.content, event: false };
    }
    const text = fragments.get(link.slice(0, hash))?.[Number(link.slice(hash + 1)) - 1];
    return text === undefined ? undefined : { link, timestamp: parent.timestamp, content: text, event: false };
  };

  const pool = new Map<string, DetectionFixture>();
  for (const [key, verdict] of Object.entries(verdicts)) {
    const link = linkOf(key);
    if (pool.has(link)) continue;
    const fixture = lookup(link);
    if (!fixture) continue;
    fixture.event = typeof verdict === 'boolean' ? verdict : verdict.isEvent;
    pool.set(link, fixture);
  }

  const rank = (f: DetectionFixture): string => crypto.createHash('sha256').update(f.link).digest('hex');
  const sample = (event: boolean): DetectionFixture[] =>
    [...pool.values()]
      .filter((f) => f.event === event)
      .sort((a, b) => rank(a).localeCompare(rank(b)))
      .slice(0, perClass);

  const fixtures = [...sample(true), ...sample(false)];
  // An empty file would block every later seed while holding no corrections.
  if (fixtures.length === 0) {
    throw new Error(`No cached verdict in ${cacheDir} could be matched to a message; nothing was written`);
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(fixtures, null, 2) + '\n');
  console.log(
    `Seeded ${fixtures.length} fixtures from ${pool.size} cached verdicts into ${outFile}. ` +
      'The labels are the model’s verdicts: correct them by hand before trusting a figure.'
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
