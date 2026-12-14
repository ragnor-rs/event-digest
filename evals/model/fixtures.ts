import * as fs from 'node:fs';
import * as path from 'node:path';

/** The checkout this file belongs to: `evals/model/` is two levels below it. */
const REPOSITORY_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Where the model evals keep their fixtures and their cache.
 *
 * Outside the repository and named by `EVAL_FIXTURES_DIR`, with no default:
 * the fixtures hold messages from private groups, so nothing about them may be
 * committed — not even the directory a particular machine keeps them in.
 */
export function fixturesDir(): string {
  const dir = process.env.EVAL_FIXTURES_DIR;
  if (!dir) {
    throw new Error(
      'EVAL_FIXTURES_DIR is not set. Point it at a directory outside the repository that holds the eval fixtures ' +
        '(see .env.example).'
    );
  }
  const resolved = path.resolve(dir);
  // A directory inside the checkout would leave private message text one
  // `git add -A` away from a commit, since nothing ignores it.
  const relative = path.relative(REPOSITORY_ROOT, resolved);
  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
    throw new Error(`EVAL_FIXTURES_DIR (${resolved}) is inside the repository; point it at a directory outside it`);
  }
  return resolved;
}

/** The detection fixtures: one message each, labelled by whether it announces a single event. */
export const DETECTION_FIXTURES_FILE = 'event-detection.json';

export interface DetectionFixture {
  link: string;
  timestamp: string;
  content: string;
  /** The label: true when the message announces a single specific event, as step 4 is asked to judge */
  event: boolean;
}

/**
 * Reads a fixtures file and checks each entry, failing on a malformed or
 * duplicated one. `check` names what is wrong with an entry, or returns nothing.
 */
function readFixtures<T extends { link: string }>(
  dir: string,
  name: string,
  seedCommand: string,
  check: (fixture: T) => string | undefined
): T[] {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    throw new Error(`No fixtures at ${file}. Seed them with \`${seedCommand}\`.`);
  }
  const fixtures = JSON.parse(fs.readFileSync(file, 'utf8')) as T[];
  const seen = new Set<string>();
  for (const fixture of fixtures) {
    const problem = typeof fixture.link !== 'string' ? 'no link' : check(fixture);
    if (problem) {
      throw new Error(`Malformed fixture in ${file} (${problem}): ${JSON.stringify(fixture).slice(0, 120)}`);
    }
    if (seen.has(fixture.link)) {
      throw new Error(`Fixture ${fixture.link} appears twice in ${file}`);
    }
    seen.add(fixture.link);
  }
  return fixtures;
}

/** Reads and checks the detection fixtures, failing on a malformed or duplicated entry. */
export function loadDetectionFixtures(dir: string): DetectionFixture[] {
  return readFixtures<DetectionFixture>(dir, DETECTION_FIXTURES_FILE, 'npm run eval:detection:seed', (f) =>
    typeof f.content !== 'string' || typeof f.event !== 'boolean' ? 'content or label missing' : undefined
  );
}

/** A day as `YYYY-MM-DD`: the form `takenOn` is written in. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Fields every fixture of a GPT step that reads a post shares. `takenOn` is the
 * day the fixture was taken: the eval hands it to the step as "today", so a
 * relative date in the post ("tomorrow at 19:00") resolves against the day the
 * label was written for, not against the day the eval happens to run.
 */
interface PostFixture {
  link: string;
  /** When the message was posted, as an ISO instant */
  timestamp: string;
  content: string;
  takenOn: string;
}

function checkPost(f: PostFixture): string | undefined {
  if (typeof f.content !== 'string') return 'no content';
  if (typeof f.timestamp !== 'string' || Number.isNaN(new Date(f.timestamp).getTime())) return 'bad timestamp';
  if (typeof f.takenOn !== 'string' || !DAY.test(f.takenOn)) return 'takenOn is not YYYY-MM-DD';
  return undefined;
}

/** The schedule fixtures: one event announcement each, labelled with the start the post states. */
export const SCHEDULE_FIXTURES_FILE = 'schedule-extraction.json';

export interface ScheduleFixture extends PostFixture {
  /**
   * The label, in the form step 6's prompt asks the model for: `DD Mon YYYY HH:mm`
   * when the post states a start, `DD Mon YYYY unknown` when it names the day
   * but no time, and `unknown` when it states no date at all.
   */
  start: string;
}

/** Reads and checks the schedule fixtures. `parseStart` decides whether a label is in the step's own form. */
export function loadScheduleFixtures(dir: string, parseStart: (start: string) => unknown): ScheduleFixture[] {
  return readFixtures<ScheduleFixture>(dir, SCHEDULE_FIXTURES_FILE, 'npm run eval:schedule:seed', (f) => {
    const problem = checkPost(f);
    if (problem) return problem;
    if (typeof f.start !== 'string') return 'no start label';
    if (f.start !== 'unknown' && parseStart(f.start) === null) return `start "${f.start}" is not in the step's form`;
    return undefined;
  });
}

/** The location fixtures: one event announcement each, labelled with where the post puts it. */
export const LOCATION_FIXTURES_FILE = 'location-matching.json';

export interface LocationFixture extends PostFixture {
  /** The channel or group title, as the pipeline stamps it on a message; step 7 reads it as a weak hint */
  source?: string;
  /**
   * For a step 3 fragment, the full text of the roundup post it was split from,
   * as the pipeline attaches it; step 7 reads the heading the entry stands under
   */
  roundup?: string;
  /** Whether the post names any place at all — a venue, an address or a city */
  namesPlace: boolean;
  /** The configured location the event is in, or null when it is outside all of them or names no place */
  matchedLocation: string | null;
  /** The venue the post names, or null when it names none */
  venue: string | null;
}

/** Reads and checks the location fixtures. */
export function loadLocationFixtures(dir: string): LocationFixture[] {
  return readFixtures<LocationFixture>(dir, LOCATION_FIXTURES_FILE, 'npm run eval:location:seed', (f) => {
    const problem = checkPost(f);
    if (problem) return problem;
    if (typeof f.namesPlace !== 'boolean') return 'namesPlace is not a boolean';
    if (f.matchedLocation !== null && typeof f.matchedLocation !== 'string') return 'bad matchedLocation';
    if (f.venue !== null && typeof f.venue !== 'string') return 'bad venue';
    if (!f.namesPlace && (f.matchedLocation !== null || f.venue !== null)) {
      return 'a post naming no place has a location or a venue';
    }
    if (f.source !== undefined && typeof f.source !== 'string') return 'bad source';
    if (f.roundup !== undefined && typeof f.roundup !== 'string') return 'bad roundup';
    return undefined;
  });
}

/** The interest fixtures: one event announcement each, labelled with the configured interests it should match. */
export const INTEREST_FIXTURES_FILE = 'interest-matching.json';

export interface InterestFixture {
  link: string;
  /** When the message was posted, as an ISO instant */
  timestamp: string;
  content: string;
  /** The label: every configured interest, by its name in `userInterests`, that the event should match */
  interests: string[];
}

/** Reads and checks the interest fixtures. */
export function loadInterestFixtures(dir: string): InterestFixture[] {
  return readFixtures<InterestFixture>(dir, INTEREST_FIXTURES_FILE, 'npm run eval:interests:seed', (f) => {
    if (typeof f.content !== 'string') return 'no content';
    if (typeof f.timestamp !== 'string' || Number.isNaN(new Date(f.timestamp).getTime())) return 'bad timestamp';
    if (!Array.isArray(f.interests) || f.interests.some((i) => typeof i !== 'string')) {
      return 'interests is not a list of names';
    }
    if (new Set(f.interests).size !== f.interests.length) return 'an interest is named twice';
    return undefined;
  });
}

/** The digest-recall window: a frozen run's input and the events its owner wants out of it. */
export const DIGEST_WINDOW_FILE = 'digest-recall.json';

export interface WindowMessage {
  link: string;
  /** When the message was posted, as an ISO instant */
  timestamp: string;
  content: string;
  /** What the pipeline stamps on a fetched message as its source; step 7 reads it as a weak hint */
  source?: string;
}

/**
 * One event the owner wants in the digest, identified by the post that
 * announces it. A roundup post announces several, so `contains` picks the one
 * meant: a fragment step 3 split out of `link` counts only when its text holds
 * that phrase, compared case-insensitively. Fragment numbers are not used, since
 * they depend on the model's split and can move when the split is re-asked.
 */
export interface WantedEvent {
  link: string;
  contains?: string;
  /** What the event is, for the reader of a report; never compared */
  note: string;
}

export interface DigestWindow {
  /** The moment the run stands at, as an ISO instant: step 6 dates relative posts against it and drops what is past */
  now: string;
  messages: WindowMessage[];
  wanted: WantedEvent[];
}

/** Reads and checks the digest-recall window, failing on a malformed, duplicated or dangling entry. */
export function loadDigestWindow(dir: string): DigestWindow {
  const file = path.join(dir, DIGEST_WINDOW_FILE);
  if (!fs.existsSync(file)) {
    throw new Error(`No window at ${file}. Seed it with \`npm run eval:recall:seed\`.`);
  }
  const window = JSON.parse(fs.readFileSync(file, 'utf8')) as DigestWindow;
  const malformed = (problem: string): Error => new Error(`Malformed window in ${file}: ${problem}`);
  if (typeof window.now !== 'string' || Number.isNaN(new Date(window.now).getTime())) {
    throw malformed('now is not an instant');
  }
  if (!Array.isArray(window.messages) || !Array.isArray(window.wanted)) {
    throw malformed('messages and wanted must be lists');
  }
  const links = new Set<string>();
  for (const m of window.messages) {
    if (typeof m.link !== 'string' || typeof m.content !== 'string')
      throw malformed('a message lacks a link or content');
    if (typeof m.timestamp !== 'string' || Number.isNaN(new Date(m.timestamp).getTime())) {
      throw malformed(`${m.link} has a bad timestamp`);
    }
    if (m.source !== undefined && typeof m.source !== 'string') throw malformed(`${m.link} has a bad source`);
    if (links.has(m.link)) throw malformed(`${m.link} appears twice`);
    links.add(m.link);
  }
  const seen = new Set<string>();
  for (const w of window.wanted) {
    if (typeof w.link !== 'string' || typeof w.note !== 'string')
      throw malformed('a wanted event lacks a link or note');
    if (!links.has(w.link)) throw malformed(`wanted ${w.link} is not a message in the window`);
    if (w.contains !== undefined && (typeof w.contains !== 'string' || w.contains.trim() === '')) {
      throw malformed(`wanted ${w.link} has an empty or non-text contains`);
    }
    const key = `${w.link}|${w.contains ?? ''}`;
    if (seen.has(key)) throw malformed(`wanted ${key} appears twice`);
    seen.add(key);
  }
  return window;
}
