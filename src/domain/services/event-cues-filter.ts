import { Config } from '../../config/types';
import { Logger } from '../../shared/logger';
import { SourceMessage } from '../entities';

const SHORT_MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)';
const SHORT_WEEKDAY = '(?:mon|tue|wed|thu|fri|sat|sun)';

/**
 * Dates in short English form — "Sun, 13 Dec", "13 Dec", "Dec 13", "Sat 6" —
 * which the substring cues cannot catch: a cue of "dec" or "sun" would also
 * match "decide" or "sunset". The short names count only as whole words next
 * to a day number. Some afisha channels write every post this way.
 */
const SHORT_FORM_DATE = new RegExp(
  `\\b(?:\\d{1,2}\\s+${SHORT_MONTH}|${SHORT_MONTH}\\.?\\s+\\d{1,2}|${SHORT_WEEKDAY}\\.?,?\\s+\\d{1,2})\\b`,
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
