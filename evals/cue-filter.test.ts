import { test } from 'node:test';

import { loadCases, report } from './metrics';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { hasEventCue } from '../src/domain/services/event-cues-filter';

/**
 * Public-channel posts labelled by whether they announce at least one event — a
 * roundup counts, since step 3 splits it after this filter lets it through.
 *
 * Drawn from the cached channel posts of 2026-12-10: short-form-dated posts from
 * the channels that write them that way, announcements that pass on a keyword,
 * announcements the filter misses (mostly numeric dates such as "17.11" or
 * "23.12 16:00", which no cue covers), and posts announcing nothing.
 */
interface CueCase {
  link: string;
  announces: boolean;
  content: string;
}

/**
 * Measured at 0.871 when the set was labelled. Removing the short-form date
 * pattern takes it to 0.548, which is the regression this floor exists to catch;
 * it sits just under the measured figure so that only a real loss trips it.
 */
const RECALL_FLOOR = 0.85;

test('event-cue filter keeps the posts that announce events', () => {
  const cases = loadCases<CueCase[]>('cue-filter.json');
  const config = DEFAULT_CONFIG as unknown as Config;

  const announcements = cases.filter((c) => c.announces);
  const passed = announcements.filter((c) => hasEventCue(c.content, config));

  report(
    'Event-cue filter',
    cases.length,
    [{ name: 'recall', hits: passed.length, total: announcements.length, floor: RECALL_FLOOR }],
    [{ name: 'labelled examples', actual: cases.length, minimum: 100 }]
  );
});
