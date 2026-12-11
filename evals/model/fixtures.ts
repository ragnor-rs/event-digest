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
    return undefined;
  });
}
