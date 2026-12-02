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

export function hasEventCue(content: string, config: Config): boolean {
  const lowered = content.toLowerCase();
  for (const lang in config.eventMessageCues) {
    for (const cue of config.eventMessageCues[lang]) {
      if (lowered.includes(cue.toLowerCase())) {
        return true;
      }
    }
  }
  return SHORT_FORM_DATE.test(content);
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
