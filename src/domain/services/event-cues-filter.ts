import { Config } from '../../config/types';
import { Logger } from '../../shared/logger';
import { SourceMessage } from '../entities';

const SHORT_MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)';

/**
 * Dates in short English form — "Sun, 13 Dec", "13 Dec", "Dec 13" — which the
 * substring cues cannot catch: a cue of "dec" would also match "decide". A
 * short month counts only as a whole word next to a day number. Some afisha
 * channels write every post this way.
 *
 * Short weekdays are deliberately not matched on their own: next to a number
 * they read opening hours ("Mon 10:00-22:00") as a date, and every dated post
 * seen in this form names the month anyway.
 */
const SHORT_FORM_DATE = new RegExp(`\\b(?:\\d{1,2}\\s+${SHORT_MONTH}|${SHORT_MONTH}\\.?\\s+\\d{1,2})\\b`, 'i');

/**
 * Dates written as numbers — "17.11", "23.12 16:00", "08.03.2026", "03.12." —
 * which several channels use for every post and no keyword covers.
 *
 * The same shape is also a clock time written with a dot ("19.30") or a decimal
 * price ("2.5 GEL"), so the pattern reads the second number as a month only
 * where it is two digits from 01 to 12: "19.30" and "18.00" are not dates, and
 * neither is "2.5". A number with a currency on either side ("4.12 GEL",
 * "$3.10") is a price whatever its shape, one followed by "%" is a share, and
 * one that runs on into further digits ("1.12.3", "3.10,5") is a version or a
 * decimal rather than a date.
 *
 * What this still admits is any other number whose fraction happens to be 01
 * to 12: a clock time ("19.05", "20.10"), which no text test can tell from the
 * 19th of May, and a two-part version ("Python 3.12").
 */
const NUMERIC_DATE = new RegExp(
  '(?<![\\d.,])(?<!(?:[$€₾₽]|\\b(?:gel|usd|eur))\\s?)' +
    '(?:0?[1-9]|[12]\\d|3[01])\\.(?:0[1-9]|1[0-2])(?:\\.(?:\\d{4}|\\d{2}))?(?!\\d|[.,]\\d)' +
    '(?!\\s*(?:%|gel|lari|лар|₾|\\$|€|usd|eur|руб|₽))',
  'i'
);

export function hasEventCue(content: string, config: Config): boolean {
  const lowered = content.toLowerCase();
  for (const lang in config.eventMessageCues) {
    for (const cue of config.eventMessageCues[lang]) {
      if (lowered.includes(cue.toLowerCase())) {
        return true;
      }
    }
  }
  return SHORT_FORM_DATE.test(content) || NUMERIC_DATE.test(content);
}

export async function filterByEventCues(
  messages: SourceMessage[],
  config: Config,
  logger: Logger
): Promise<SourceMessage[]> {
  const eventMessages = messages.filter((msg) => hasEventCue(msg.content, config));

  logger.log(`  Found ${eventMessages.length} messages with event cues`);
  return eventMessages;
}
