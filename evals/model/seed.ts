/**
 * What the seed scripts share: reading the pipeline's cache, finding the text
 * of a message a cached result is keyed by, sampling, and writing a fixtures
 * file without overwriting the hand corrections an existing one holds.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { parseArgs } from '../../src/config';
import { Config } from '../../src/config/types';
import { CachedChannel, ENTITY_FILE, entityKey } from '../../src/data/entity-cache';

export interface CachedMessage {
  timestamp: string;
  content: string;
  link: string;
}

export function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

/**
 * The pipeline's configuration, for a seed that reads it. `parseArgs` rejects
 * an option it does not know, so the seed's own options — each followed by its
 * value — are taken out of the command line it is shown.
 */
export function pipelineConfig(seedOptions: string[]): Config {
  const argv = process.argv;
  const kept = argv.slice(0, 2);
  for (let i = 2; i < argv.length; i++) {
    if (seedOptions.includes(argv[i])) {
      i++;
    } else {
      kept.push(argv[i]);
    }
  }
  process.argv = kept;
  try {
    return parseArgs();
  } finally {
    process.argv = argv;
  }
}

/** A `--<name>` option that has to be a positive whole number, or its default. */
export function countArg(name: string, fallback: number): number {
  const value = Number(argValue(name) ?? fallback);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive whole number, not ${argValue(name)}`);
  }
  return value;
}

/** The pipeline's cache directory, `--from` or `.cache`. */
export function cacheDirArg(): string {
  return path.resolve(argValue('--from') ?? '.cache');
}

export function readStore<T>(cacheDir: string, store: string): T {
  const file = path.join(cacheDir, `${store}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(`No ${store} store at ${file}; point --from at the pipeline's .cache directory`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

/** Cache keys are `<link>|<scope>…`; a store may hold several variants of one link. */
export function linkOf(key: string): string {
  const index = key.indexOf('|');
  return index === -1 ? key : key.slice(0, index);
}

/** The link of the roundup a step 3 fragment (`<parent>#<n>`) was split from; none for a whole post. */
export function parentLinkOf(link: string): string | undefined {
  const hash = link.lastIndexOf('#');
  return hash === -1 ? undefined : link.slice(0, hash);
}

/**
 * Finds the message a cached result was keyed by, from the pipeline's message
 * and digest-split stores. A step 3 fragment's link is `<parent>#<n>`, and its
 * text lives in the parent's split, 1-based; it takes the parent's timestamp.
 */
export function messageLookup(cacheDir: string): (link: string) => CachedMessage | undefined {
  const sources = readStore<Record<string, CachedMessage[]>>(cacheDir, 'telegram_messages');
  const splits = readStore<Record<string, string[]>>(cacheDir, 'digest_splits');

  const byLink = new Map<string, CachedMessage>();
  for (const messages of Object.values(sources)) {
    for (const message of messages) {
      byLink.set(message.link, message);
    }
  }
  const fragments = new Map<string, string[]>();
  for (const [key, texts] of Object.entries(splits)) {
    if (texts.length > 0) {
      fragments.set(linkOf(key), texts);
    }
  }

  return (link) => {
    const parentLink = parentLinkOf(link);
    const parent = byLink.get(parentLink ?? link);
    if (!parent) return undefined;
    if (parentLink === undefined) {
      return { link, timestamp: parent.timestamp, content: parent.content };
    }
    const text = fragments.get(parentLink)?.[Number(link.slice(parentLink.length + 1)) - 1];
    return text === undefined ? undefined : { link, timestamp: parent.timestamp, content: text };
  };
}

/**
 * Finds the title of the channel a message link belongs to, from the pipeline's
 * entity file, which keeps one per channel configured by handle. A link whose
 * channel the file does not hold, or holds without a title, has none — and so
 * does every link when the file is absent, which is a cache that never fetched.
 */
export function sourceTitles(cacheDir: string): (link: string) => string | undefined {
  const file = path.join(cacheDir, ENTITY_FILE);
  const entities: Record<string, CachedChannel> = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  return (link) => {
    const handle = /^https:\/\/t\.me\/([^/]+)\//.exec(link)?.[1];
    return handle === undefined ? undefined : entities[entityKey(handle)]?.title;
  };
}

/**
 * Up to `count` of `pool`, ordered by a hash of the link, which spreads the
 * sample across sources and makes a reseed pick the same messages.
 */
export function sample<T extends { link: string }>(pool: T[], count: number): T[] {
  const rank = (item: T): string => crypto.createHash('sha256').update(item.link).digest('hex');
  return [...pool].sort((a, b) => rank(a).localeCompare(rank(b))).slice(0, count);
}

/** The local calendar day of `date` as `YYYY-MM-DD`. */
export function localDay(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Where a seed writes, refused when a file is already there, since it may hold hand corrections. */
export function seedTarget(file: string): string {
  if (fs.existsSync(file)) {
    throw new Error(`${file} already exists and may hold hand corrections; move it aside to reseed`);
  }
  return file;
}

/** Writes the seeded fixtures, refusing an empty set, which would block every later seed while holding nothing. */
export function writeSeed(file: string, fixtures: unknown[], source: string, poolSize: number): void {
  if (fixtures.length === 0) {
    throw new Error(`No cached result in ${source} could be matched to a message; nothing was written`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(fixtures, null, 2) + '\n');
  console.log(
    `Seeded ${fixtures.length} fixtures from ${poolSize} cached results into ${file}. ` +
      'The labels are the model’s answers: correct them by hand before trusting a figure.'
  );
}

/** Runs a seed's entry point, printing a failure as one line and exiting non-zero. */
export function runSeed(main: () => void): void {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
