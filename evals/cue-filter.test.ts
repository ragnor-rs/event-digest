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
 * the channels that write them that way, numeric-dated posts ("17.11",
 * "23.12 16:00", "08.03.2026"), announcements that pass on a keyword, and posts
 * announcing nothing.
 *
 * A case carrying `notADate` is a post whose every number of the numeric date's
 * shape is something else — a clock time written with a dot ("21.45", "20.30"),
 * a decimal price ("13.50 gel", "$12.99") or a decimal ("PM2.5"). They are
 * labelled for whether they announce like any other case, and are also checked
 * with the keyword cues switched off, since most of them carry a keyword and
 * would otherwise pass without showing what the date patterns make of the
 * number.
 *
 * What the filter still misses: posts that name no date at all, only a time
 * range ("🕗 20:00–23:00") or a misspelt keyword ("сегодгя").
 */
interface CueCase {
  link: string;
  announces: boolean;
  notADate?: string;
  content: string;
}

/**
 * Measured at 0.968 (122 of 126). Removing the numeric date pattern takes it to
 * 0.873, which is the regression this floor exists to catch; it sits just under
 * the measured figure so that only a real loss trips it.
 */
const RECALL_FLOOR = 0.96;

/**
 * Every decoy must be rejected: one passing means the date patterns read a time
 * or a price as a day and month. A pattern taking any "d.d" for a date rejects
 * none of them.
 */
const DECOY_REJECTION_FLOOR = 1;

/**
 * Constructed text, not posts: each one reaches a refusal in the numeric date
 * pattern that every labelled decoy is already turned away from by its month
 * rule, because the labelled decoys' fractions are all outside 01–12. None of
 * these shapes occurs in the 2,205 public-channel posts of the 2026-12-10
 * message cache, so the labelled set cannot carry them. Each one passes when its
 * refusal is removed.
 */
const CONSTRUCTED_DECOYS = [
  'Lunch set 4.12 GEL', // currency after
  'Coffee and cake, $3.10 each', // currency before
  'Inflation was 1.05% last month', // a share
  'Release 1.12.3 is out', // runs on into a third part
  'Version 3.1.12 is out', // runs on from a part before it
  'The index rose by 3.10,5 points', // runs on into a decimal comma
];

test('numeric date pattern refuses prices, shares and versions shaped like dates', () => {
  const datePatternsOnly = { ...(DEFAULT_CONFIG as unknown as Config), eventMessageCues: {} };
  const rejected = CONSTRUCTED_DECOYS.filter((text) => !hasEventCue(text, datePatternsOnly));

  report('Numeric date refusals (constructed text)', CONSTRUCTED_DECOYS.length, [
    { name: 'constructed decoys rejected', hits: rejected.length, total: CONSTRUCTED_DECOYS.length, floor: 1 },
  ]);
});

test('event-cue filter keeps the posts that announce events', () => {
  const cases = loadCases<CueCase[]>('cue-filter.json');
  const config = DEFAULT_CONFIG as unknown as Config;
  const datePatternsOnly = { ...config, eventMessageCues: {} };

  const announcements = cases.filter((c) => c.announces);
  const passed = announcements.filter((c) => hasEventCue(c.content, config));

  const decoys = cases.filter((c) => c.notADate !== undefined);
  const rejected = decoys.filter((c) => !hasEventCue(c.content, datePatternsOnly));

  report(
    'Event-cue filter',
    cases.length,
    [
      { name: 'recall', hits: passed.length, total: announcements.length, floor: RECALL_FLOOR },
      {
        name: 'dotted times and prices not read as dates',
        hits: rejected.length,
        total: decoys.length,
        floor: DECOY_REJECTION_FLOOR,
      },
    ],
    [
      { name: 'labelled examples', actual: cases.length, minimum: 100 },
      { name: 'labelled decoys', actual: decoys.length, minimum: 6 },
    ]
  );
});
