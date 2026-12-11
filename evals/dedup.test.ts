import { test } from 'node:test';

import { loadCases, report } from './metrics';
import { DEFAULT_CONFIG } from '../src/config/defaults';
import { Config } from '../src/config/types';
import { DigestEvent } from '../src/domain/entities';
import { deduplicateEvents } from '../src/domain/services/event-deduplicator';
import { Logger } from '../src/shared/logger';

/** Step 9 logs its own summary; the eval prints its metrics instead. */
class SilentLogger extends Logger {
  log(): void {}
}

/**
 * Every dated public-channel event of four days (2026-10-24, 2026-11-15,
 * 2026-11-27 and 2026-12-03), as the pipeline hands them to step 9: source text,
 * the date and time step 6 extracted, and the venue step 7 extracted where the
 * cache holds one. Digest fragments are included, since they are what makes
 * duplicates hard.
 *
 * `duplicateClusters` lists every group of postings that are one event, checked
 * by hand across each whole day. Any two events not in one cluster are distinct,
 * so the set holds many same-day non-duplicate pairs — including ones at the
 * same minute or venue, which is where false merges come from.
 */
interface DedupEvent {
  link: string;
  posted: string;
  start: string;
  timeKnown: boolean;
  venue: string | null;
  content: string;
}

interface DedupCases {
  events: DedupEvent[];
  duplicateClusters: string[][];
}

/** Each unordered pair within each group, as a sortable key. */
function pairs(groups: string[][]): Set<string> {
  const out = new Set<string>();
  for (const group of groups) {
    const sorted = [...group].sort();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        out.add(`${sorted[i]}\n${sorted[j]}`);
      }
    }
  }
  return out;
}

/**
 * A step 3 fragment's link is `<parent>#<n>` and its `originId` is the parent's,
 * as the splitter hands it on, so fragments of one roundup share one origin here
 * exactly as they do in a run.
 */
function toDigestEvent(event: DedupEvent): DigestEvent {
  const originId = event.link.replace(/#\d+$/, '');
  return {
    message: { timestamp: new Date(event.posted), content: event.content, link: event.link, originId },
    start_datetime: new Date(event.start),
    start_time_known: event.timeKnown,
    event_location: event.venue ? { venue: event.venue, confidence: 1 } : undefined,
  };
}

/**
 * Measured at 1.000 precision (38 of 38 merged pairs) and 0.745 recall (38 of
 * 51). The floors sit just under those figures so that the eval guards against
 * a loss and a fix shows as a rise. A single false merge takes precision to
 * 0.974 (38/39) and still clears its floor; two take it to 0.950 (38/40), which
 * does not.
 *
 * The 13 missed pairs are announcements of one event that neither share a
 * venue step 7 extracted nor state the same minute: a festival announced as a
 * weekend in one post and as a 16:00 start in another; a fragment against a
 * long original whose wording it does not reuse.
 */
const PRECISION_FLOOR = 0.96;
const RECALL_FLOOR = 0.72;

test('deduplication merges the same event and nothing else', async () => {
  const cases = loadCases<DedupCases>('dedup.json');
  const config = { ...DEFAULT_CONFIG, deduplicateEvents: true } as unknown as Config;

  const result = await deduplicateEvents(cases.events.map(toDigestEvent), config, new SilentLogger(false));
  const predictedClusters = result.map((e) => [e.message.link, ...(e.duplicate_sources ?? []).map((m) => m.link)]);

  const predicted = pairs(predictedClusters);
  const gold = pairs(cases.duplicateClusters);
  const correct = [...predicted].filter((pair) => gold.has(pair)).length;

  // Same local calendar day, which is the only scope step 9 compares within.
  const byDay = new Map<string, string[]>();
  for (const event of cases.events) {
    const day = new Date(event.start).toDateString();
    byDay.set(day, [...(byDay.get(day) ?? []), event.link]);
  }
  const sameDayPairs = pairs([...byDay.values()]);
  const nonDuplicateSameDay = [...sameDayPairs].filter((pair) => !gold.has(pair)).length;

  report(
    'Deduplication (pairwise)',
    cases.events.length,
    [
      { name: 'precision', hits: correct, total: predicted.size, floor: PRECISION_FLOOR },
      { name: 'recall', hits: correct, total: gold.size, floor: RECALL_FLOOR },
    ],
    [
      { name: 'hand-checked duplicate clusters', actual: cases.duplicateClusters.length, minimum: 8 },
      { name: 'non-duplicate same-day pairs', actual: nonDuplicateSameDay, minimum: 20 },
    ]
  );
});
