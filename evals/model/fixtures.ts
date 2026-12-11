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

/** Reads and checks the detection fixtures, failing on a malformed or duplicated entry. */
export function loadDetectionFixtures(dir: string): DetectionFixture[] {
  const file = path.join(dir, DETECTION_FIXTURES_FILE);
  if (!fs.existsSync(file)) {
    throw new Error(`No detection fixtures at ${file}. Seed them with \`npm run eval:detection:seed\`.`);
  }
  const fixtures = JSON.parse(fs.readFileSync(file, 'utf8')) as DetectionFixture[];
  const seen = new Set<string>();
  for (const fixture of fixtures) {
    if (typeof fixture.link !== 'string' || typeof fixture.content !== 'string' || typeof fixture.event !== 'boolean') {
      throw new Error(`Malformed fixture in ${file}: ${JSON.stringify(fixture).slice(0, 120)}`);
    }
    if (seen.has(fixture.link)) {
      throw new Error(`Fixture ${fixture.link} appears twice in ${file}`);
    }
    seen.add(fixture.link);
  }
  return fixtures;
}
