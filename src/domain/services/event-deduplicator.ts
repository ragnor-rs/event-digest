import { Config } from '../../config/types';
import { Logger } from '../../shared/logger';
import { DigestEvent } from '../entities';

/**
 * Share of tokens two source posts must share to count as the same posting.
 * Aggregator channels copy announcements near-verbatim, so a genuine cross-post
 * looks almost identical. Kept strict even though it is the only signal here:
 * two different events at one venue share a lot of boilerplate, and a false
 * merge silently drops an event from the digest.
 */
const CONTENT_SIMILARITY_THRESHOLD = 0.8;

/**
 * Share of the *shorter* post's tokens that must appear in the longer one.
 *
 * A venue announcing the same concert twice does not repost verbatim: it
 * trims the blurb, drops a paragraph, swaps the ticket link. The second post
 * is then close to a subset of the first, which Jaccard punishes for the
 * length difference alone — a real repeat announcement measured 0.61 by
 * Jaccard but 0.88 by containment. Containment ignores what only the longer
 * post says, so it survives the trimming.
 */
const CONTENT_CONTAINMENT_THRESHOLD = 0.8;

/**
 * Containment only applies to posts with this many distinct tokens. Below it,
 * a handful of generic words ("концерт", "билеты", "Tbilisi") can sit inside
 * any longer announcement, so the symmetric measure stays in charge.
 */
const MIN_CONTAINMENT_TOKENS = 20;

/** Tokens shorter than this are prepositions and noise, not event identity. */
const MIN_TOKEN_LENGTH = 3;

/**
 * A venue needs one token at least this long to identify a place on its own.
 *
 * "bar", "hall" and "club" sit inside half the venue names in a city, so a venue
 * extracted as nothing but those cannot carry an identity — the time-and-venue
 * rule below declines to fire rather than merge on it.
 */
const MIN_VENUE_TOKEN_LENGTH = 4;

/**
 * Reduces text to a comparable token set: lowercased, punctuation and emoji
 * stripped, short words dropped. Latin and Cyrillic are both kept.
 */
function tokenize(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ');

  return new Set(cleaned.split(/\s+/).filter((token) => token.length >= MIN_TOKEN_LENGTH));
}

/**
 * Words that say when an event is, what it costs or how its listing is laid out,
 * never which event it is.
 *
 * Every line of an aggregator's roundup is written in one template — date, time,
 * name, place, price — so two lines naming different events still share the
 * month, the weekday, the year and the currency. In a one-line fragment those are
 * most of its tokens: "24 октября 2026, 21:00 — MGZAVREBI. ACADEMY. 70 GEL" and
 * "24–25 октября 2026, 21:00 — SHANNON GIBBONS QUARTET. TATUZA Jazz Club." share
 * 0.60 of their tokens and nothing that names either event. A channel posting in
 * one fixed layout ("⏱️ 19:00 📅 Thu, 3 Dec … 📢 Event Description 💰 Free")
 * repeats its labels and short date forms the same way.
 *
 * The Russian forms are spelled out case by case rather than as open stems, since
 * a stem matches names too: "март" would take "Мартвили" with it.
 */
const SCHEDULE_AND_PRICE_WORD = new RegExp(
  '^(' +
    [
      'январ[ьяею]',
      'феврал[ьяею]',
      'март[аеу]?',
      'апрел[ьяею]',
      'ма[йяею]',
      'июн[ьяею]',
      'июл[ьяею]',
      'август[аеу]?',
      'сентябр[ьяею]',
      'октябр[ьяею]',
      'ноябр[ьяею]',
      'декабр[ьяею]',
      'january',
      'february',
      'march',
      'april',
      'may',
      'june',
      'july',
      'august',
      'september',
      'october',
      'november',
      'december',
      'jan',
      'feb',
      'mar',
      'apr',
      'jun',
      'jul',
      'aug',
      'sep',
      'sept',
      'oct',
      'nov',
      'dec',
      'понедельник[аеу]?',
      'вторник[аеу]?',
      'сред[аеуы]',
      'четверг[аеу]?',
      'пятниц[аеуы]',
      'суббот[аеуы]',
      'воскресень[еяю]',
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
      'saturday',
      'sunday',
      'mon',
      'tue',
      'tues',
      'wed',
      'thu',
      'thur',
      'thurs',
      'fri',
      'sat',
      'sun',
      'gel',
      'лари',
      'euro',
      'евро',
      'free',
      'бесплатно',
      'event',
      'description',
      'details',
      'tickets',
      'registration',
      'подробнее',
      'билеты',
      'регистрация',
    ].join('|') +
    ')$',
  'u'
);

/**
 * The tokens that can name an event: the content's tokens without the schedule,
 * price and layout words above and any token carrying a digit ("2026", "19",
 * "3декабря2026").
 */
function identityTokens(tokens: Set<string>): Set<string> {
  return new Set([...tokens].filter((token) => !/\p{N}/u.test(token) && !SCHEDULE_AND_PRICE_WORD.test(token)));
}

function sharedTokens(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  return shared;
}

/** Jaccard index: shared tokens over total distinct tokens. */
function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;

  const shared = sharedTokens(a, b);
  return shared / (a.size + b.size - shared);
}

/** Overlap coefficient: shared tokens over the smaller set. */
function containment(a: Set<string>, b: Set<string>): number {
  const smaller = Math.min(a.size, b.size);
  if (smaller === 0) return 0;

  return sharedTokens(a, b) / smaller;
}

/** Events are only compared within a calendar day. */
function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * Content overlap that identifies the same event on its own, whatever the length.
 *
 * The length-aware rules below assume a duplicate is a *cross-post*: one channel
 * copying another's announcement. Digest fragments broke that assumption — two
 * aggregators each rewrite the same listing in one line, so the texts are short,
 * independently worded, and land under MIN_CONTAINMENT_TOKENS where Jaccard
 * punishes them. Measured on the 2026-10-01 run, two real pairs sat at exactly
 * 1.00 containment while the highest non-duplicate same-day pair reached 0.26,
 * so a near-total overlap is safe to act on at any length.
 */
const NEAR_IDENTICAL_CONTAINMENT = 0.9;

/**
 * Overlap of identity tokens required to confirm a same-minute match.
 *
 * Start times cluster hard — 19:00 and 20:00 are most of the digest — so the
 * minute alone is worthless: on the 2026-10-01 run it would have merged 15
 * unrelated pairs. The corroborating overlap is measured on `identityTokens`,
 * not on the whole content: two lines of one aggregator's template share the
 * date and the price whatever they announce, and measured on whole content they
 * cleared this bar while naming different events. On the dedup eval's four days,
 * every merge this rule makes on identity tokens is a real duplicate, and the
 * bar can move between 0.30 and 0.40 without changing one.
 */
const SAME_TIME_CONTAINMENT = 0.35;

/**
 * Identity tokens two same-minute posts must share, whatever share of them that is.
 *
 * A one-line fragment can have two or three identity tokens, and one of them is
 * often the city its template names ("TRUSO. Tbilisi" / "KAZBEGI. Tbilisi"), so a
 * single shared word clears any ratio on its own. Two at least is a name.
 */
const MIN_SAME_TIME_SHARED_TOKENS = 2;

interface Candidate {
  event: DigestEvent;
  contentTokens: Set<string>;
  identityTokens: Set<string>;
}

/**
 * Two different messages carved out of one source post: fragments step 3 split a
 * roundup into, which are different events by that step's own judgement. Both
 * carry the parent's `originId`, and their texts differ. The same post reaching
 * the pipeline twice — fetched under two labels for one chat — also carries one
 * `originId`, but with the same text, and is one event.
 */
function splitFromOnePost(a: Candidate, b: Candidate): boolean {
  return a.event.message.originId === b.event.message.originId && a.event.message.content !== b.event.message.content;
}

/**
 * The venue reduced to comparable tokens, or undefined when it cannot identify a
 * place: absent, or nothing but short generic words. "bar", "hall" and "club"
 * sit inside half the venue names in a city, so merging on one would be reckless.
 */
function venueTokens(event: DigestEvent): Set<string> | undefined {
  const venue = event.event_location?.venue;
  if (!venue) return undefined;

  const tokens = tokenize(venue);
  if (tokens.size === 0 || ![...tokens].some((token) => token.length >= MIN_VENUE_TOKEN_LENGTH)) {
    return undefined;
  }
  return tokens;
}

/** The same place, allowing one side to name it more fully ("21PM" / "21PM — Kitchen, Coffee & Bar"). */
function sameVenue(a: Candidate, b: Candidate): boolean {
  const venueA = venueTokens(a.event);
  const venueB = venueTokens(b.event);
  if (!venueA || !venueB) return false;

  return containment(venueA, venueB) === 1;
}

/**
 * Whether the clock times are compatible — equal, or unknown on at least one side.
 *
 * A venue running two different events in one day is ordinary (a cinema, a bar
 * with a quiz then a gig), and two stated times that disagree are the evidence
 * that distinguishes them. An unstated time is not evidence either way: it is
 * parked at a fixed hour, so comparing it would be comparing a placeholder.
 */
function timesCompatible(a: Candidate, b: Candidate): boolean {
  if (a.event.start_time_known === false || b.event.start_time_known === false) return true;

  const timeA = a.event.start_datetime?.getTime();
  const timeB = b.event.start_datetime?.getTime();
  return timeA !== undefined && timeA === timeB;
}

/** The same stated minute, with both announcements actually stating one. */
function sameStatedTime(a: Candidate, b: Candidate): boolean {
  if (a.event.start_time_known === false || b.event.start_time_known === false) return false;

  const timeA = a.event.start_datetime?.getTime();
  const timeB = b.event.start_datetime?.getTime();
  return timeA !== undefined && timeA === timeB;
}

/**
 * Two postings are the same event when one source post says nearly everything
 * the other does. For posts long enough to have an identity of their own that
 * is measured by containment, which tolerates a reworded or shortened repeat;
 * shorter posts fall back to Jaccard, where a length difference is evidence
 * rather than noise.
 */
function isDuplicate(a: Candidate, b: Candidate): boolean {
  if (splitFromOnePost(a, b)) return false;

  const shorter = Math.min(a.contentTokens.size, b.contentTokens.size);
  const contentOverlap = containment(a.contentTokens, b.contentTokens);

  const sameText =
    shorter < MIN_CONTAINMENT_TOKENS
      ? similarity(a.contentTokens, b.contentTokens) >= CONTENT_SIMILARITY_THRESHOLD
      : contentOverlap >= CONTENT_CONTAINMENT_THRESHOLD;

  if (sameText || contentOverlap >= NEAR_IDENTICAL_CONTAINMENT) return true;

  // Beyond the text: what the event *is*, rather than how it was written up.
  // Fragments of two different aggregators' roundups describe one listing in one
  // line each, independently and often in different languages — on the
  // 2026-10-01 run a Russian fragment and an English post for the same club
  // night shared 0.40 of their tokens, and another real pair only 0.22. Text
  // alone cannot separate those from unrelated events, which also sit near 0.2;
  // the venue and the stated time can.
  if (sameVenue(a, b) && timesCompatible(a, b)) return true;

  return (
    sameStatedTime(a, b) &&
    sharedTokens(a.identityTokens, b.identityTokens) >= MIN_SAME_TIME_SHARED_TOKENS &&
    containment(a.identityTokens, b.identityTokens) >= SAME_TIME_CONTAINMENT
  );
}

/**
 * Step 9: collapses the same event announced by several sources into one entry.
 *
 * Runs before description so that duplicates never reach the describer, which is
 * the costliest AI step (one output block per event, batch size 3). The price is
 * that no normalised title exists yet, so the comparison is on the source posts
 * alone: cross-posts and reworded repeat announcements collapse, two independent
 * write-ups that share only the facts do not.
 *
 * Makes no AI calls, so it is neither cached nor rate-limited.
 *
 * The surviving copy is the earliest posting — the original announcement rather
 * than an aggregator's repost — and the others are kept on `duplicate_sources`
 * so no source link is lost.
 */
export async function deduplicateEvents(events: DigestEvent[], config: Config, logger: Logger): Promise<DigestEvent[]> {
  if (!config.deduplicateEvents) {
    logger.verbose('  Deduplication disabled, keeping all events');
    return events;
  }

  const byDay = new Map<string, Candidate[]>();
  const undated: DigestEvent[] = [];

  for (const event of events) {
    if (!event.start_datetime) {
      // No day to cluster within; pass through untouched rather than guess.
      undated.push(event);
      continue;
    }
    const key = dayKey(event.start_datetime);
    const contentTokens = tokenize(event.message.content);
    const candidate: Candidate = {
      event,
      contentTokens,
      identityTokens: identityTokens(contentTokens),
    };
    byDay.set(key, [...(byDay.get(key) ?? []), candidate]);
  }

  const deduplicated: DigestEvent[] = [];
  let collapsed = 0;

  for (const candidates of byDay.values()) {
    // Earliest posting first, so the survivor of each cluster is the original.
    const ordered = [...candidates].sort(
      (a, b) => a.event.message.timestamp.getTime() - b.event.message.timestamp.getTime()
    );

    const clusters: { primary: Candidate; duplicates: Candidate[] }[] = [];
    for (const candidate of ordered) {
      // Matching any member, not just the primary, lets a chain of successive
      // rewrites stay one event: the third post can resemble the second
      // without still resembling the original announcement. A cluster already
      // holding a sibling fragment of this candidate is not joined, since the
      // chain would otherwise merge through a third post what the pair never may.
      const existing = clusters.find((cluster) => {
        const members = [cluster.primary, ...cluster.duplicates];
        return (
          !members.some((member) => splitFromOnePost(member, candidate)) &&
          members.some((member) => isDuplicate(member, candidate))
        );
      });
      if (existing) {
        existing.duplicates.push(candidate);
        collapsed += 1;
      } else {
        clusters.push({ primary: candidate, duplicates: [] });
      }
    }

    for (const cluster of clusters) {
      if (cluster.duplicates.length === 0) {
        deduplicated.push(cluster.primary.event);
        continue;
      }

      // Every posting the cluster absorbed, including any the events being
      // merged had already absorbed, so the digest can list them all.
      const mergedSources = [
        ...(cluster.primary.event.duplicate_sources ?? []),
        ...cluster.duplicates.flatMap((d) => [d.event.message, ...(d.event.duplicate_sources ?? [])]),
      ];

      // The survivor is the earliest posting, which is often the one announced
      // before the hour was settled. If a later copy of the same event does state
      // a time, take it rather than report "(time unspecified)" for a time we know.
      const timed =
        cluster.primary.event.start_time_known === false
          ? cluster.duplicates.find((d) => d.event.start_time_known !== false)
          : undefined;

      logger.verbose(
        `    ⧉ Merged ${cluster.duplicates.length} duplicate(s) into ${cluster.primary.event.message.link}: ` +
          mergedSources.map((m) => m.link).join(', ')
      );
      deduplicated.push({
        ...cluster.primary.event,
        ...(timed ? { start_datetime: timed.event.start_datetime, start_time_known: true } : {}),
        duplicate_sources: mergedSources,
      });
    }
  }

  const result = [...deduplicated, ...undated];
  logger.log(`  Collapsed ${collapsed} duplicate(s) into ${result.length} distinct events`);
  return result;
}
