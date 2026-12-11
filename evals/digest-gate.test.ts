import { test } from 'node:test';

import { loadCases, report } from './metrics';
import { looksLikeDigest } from '../src/domain/services/digest-splitter';

/**
 * Public-channel posts that passed the event-cue filter, labelled by whether they
 * list two or more distinct events — what step 3 would split.
 *
 * Drawn from the cached channel posts of 2026-12-10: a random sample of posts
 * the gate admits, labelled from the splitter's cached verdict and corrected by
 * hand where it split something that lists no events; digests the gate misses,
 * found by hand (two-event programmes, hike schedules written in prose, daily
 * "All events" lists); and a random sample of posts the gate rejects.
 */
interface GateCase {
  link: string;
  digest: boolean;
  content: string;
}

/**
 * Measured at 0.430 precision (43/100) and 0.915 recall (43/47). The gate trades
 * precision for recall on purpose — a missed digest loses every event in it, a
 * false candidate costs one model call — so both floors sit just under the
 * measured figures and only guard against a loss.
 *
 * The four digests still missed are all `hikingmax` and `tbilisi_expat_community`
 * posts: a schedule announced in prose or as a link, and daily lists whose entries
 * open with a clock emoji and put the time at the end of the line. Two non-digests
 * are admitted only by the leading-entry rule: a two-day tour's day-by-day
 * itinerary and one night's lineup with set times, both laid out exactly as a
 * two-event programme is.
 */
const PRECISION_FLOOR = 0.42;
const RECALL_FLOOR = 0.9;

test('digest gate offers roundup posts to the splitter', () => {
  const cases = loadCases<GateCase[]>('digest-gate.json');

  const admitted = cases.filter((c) =>
    looksLikeDigest({ timestamp: new Date(0), content: c.content, link: c.link, originId: c.link })
  );
  const digests = cases.filter((c) => c.digest);
  const admittedDigests = admitted.filter((c) => c.digest);

  report(
    'Digest candidate gate',
    cases.length,
    [
      { name: 'precision', hits: admittedDigests.length, total: admitted.length, floor: PRECISION_FLOOR },
      { name: 'recall', hits: admittedDigests.length, total: digests.length, floor: RECALL_FLOOR },
    ],
    [{ name: 'labelled examples', actual: cases.length, minimum: 100 }]
  );
});
