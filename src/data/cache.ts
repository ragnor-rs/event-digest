import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { GPT_MODEL } from './openai-client';
import { Config } from '../config/types';
import { getStepReasoningEffort } from '../config/validator';
import {
  SourceMessage,
  DigestEventDescription,
  EventLocation,
  EventTypeClassification,
  InterestMatch,
} from '../domain/entities';
import { CachedEventDetection, CachedSchedule, ICache } from '../domain/interfaces';
import { Logger } from '../shared/logger';

/** The inputs that determine a step's cached result, beyond the message itself */
export interface StepSignature {
  effort: string;
  prompt: string;
  /**
   * Config that changes what a step *stores*, as opposed to what it then keeps.
   * A setting that merely filters cached model output belongs on the read path
   * instead — putting it here would force GPT calls to be repeated for a decision
   * the code can make for free. No step needs this at present.
   */
  options?: string;
}

/**
 * Identifies the AI configuration that produced a cached result.
 *
 * A cached GPT result is only valid for the model, reasoning effort and prompt
 * that generated it, so all three are folded into the cache key. Changing any
 * of them self-invalidates the affected store instead of silently serving stale
 * answers, and lets different configurations coexist in the same cache file —
 * which is what makes prompt and effort A/B runs cheap to repeat.
 */
export interface CacheVariant {
  model: string;
  /** Per-GPT-store signature; only the changed step re-runs */
  steps: {
    digest_splits: StepSignature;
    messages: StepSignature;
    event_type_classification: StepSignature;
    scheduled_events: StepSignature;
    event_locations: StepSignature;
    matching_interests: StepSignature;
    events: StepSignature;
  };
}

/**
 * The variant a configuration's GPT results are cached under. The pipeline and
 * the model evals both build it here, so an eval's results are keyed exactly as
 * the pipeline's would be for the same model, effort and prompt.
 */
export function buildCacheVariant(config: Config): CacheVariant {
  return {
    model: GPT_MODEL,
    steps: {
      digest_splits: {
        effort: getStepReasoningEffort(config, 'digestSplitting'),
        prompt: config.digestSplittingPrompt ?? '',
      },
      messages: {
        effort: getStepReasoningEffort(config, 'eventDetection'),
        prompt: config.eventDetectionPrompt ?? '',
      },
      event_type_classification: {
        effort: getStepReasoningEffort(config, 'eventClassification'),
        prompt: config.eventTypeClassificationPrompt ?? '',
      },
      // includeEventsWithoutTime deliberately stays out of this signature: the
      // store holds what the model returned ({ datetime, timeKnown }), and the
      // option is applied on read, so toggling it needs no GPT calls.
      scheduled_events: {
        effort: getStepReasoningEffort(config, 'scheduleExtraction'),
        prompt: config.scheduleExtractionPrompt ?? '',
      },
      event_locations: {
        effort: getStepReasoningEffort(config, 'locationExtraction'),
        prompt: config.locationExtractionPrompt ?? '',
      },
      matching_interests: {
        effort: getStepReasoningEffort(config, 'interestMatching'),
        prompt: config.interestMatchingPrompt ?? '',
      },
      events: {
        effort: getStepReasoningEffort(config, 'eventDescription'),
        prompt: config.eventDescriptionPrompt ?? '',
      },
    },
  };
}

export class Cache implements ICache {
  private logger: Logger;
  private cacheDir: string;
  /** Short hash per GPT store, derived from the model, effort and prompt */
  private variantHashes: Record<keyof CacheVariant['steps'], string>;
  private cacheFiles: {
    telegram_messages: string;
    digest_splits: string;
    messages: string;
    event_type_classification: string;
    matching_interests: string;
    scheduled_events: string;
    event_locations: string;
    events: string;
  };
  private cache: {
    telegram_messages: Record<string, SourceMessage[]>; // source name -> source messages (step 1)
    digest_splits: Record<string, string[]>; // message link -> per-event fragments, empty when not a digest (step 3)
    messages: Record<string, CachedEventDetection>; // message link -> model verdict + score (step 4)
    event_type_classification: Record<string, EventTypeClassification>; // message link -> type + confidence (step 5)
    matching_interests: Record<string, InterestMatch[]>; // message link -> matched interests with confidence (step 8)
    scheduled_events: Record<string, CachedSchedule | null>; // message link -> extracted schedule or null if unknown (step 6)
    event_locations: Record<string, EventLocation | null>; // message link -> venue/address or null if none stated (step 7)
    events: Record<string, DigestEventDescription>; // message link -> event description object (step 10)
  };

  /**
   * @param cacheDir Where the stores live. Defaults to `.cache` under the
   *   working directory, which is the pipeline's. The model evals pass their own
   *   so a run never writes into the pipeline's files.
   */
  constructor(logger: Logger, variant: CacheVariant, cacheDir: string = path.join(process.cwd(), '.cache')) {
    this.logger = logger;
    const signature = (step: StepSignature): string =>
      this.hashPreferences(`${variant.model}|${step.effort}|${step.prompt}|${step.options ?? ''}`);
    this.variantHashes = {
      digest_splits: signature(variant.steps.digest_splits),
      messages: signature(variant.steps.messages),
      event_type_classification: signature(variant.steps.event_type_classification),
      scheduled_events: signature(variant.steps.scheduled_events),
      event_locations: signature(variant.steps.event_locations),
      matching_interests: signature(variant.steps.matching_interests),
      events: signature(variant.steps.events),
    };
    this.cacheDir = cacheDir;
    this.cacheFiles = {
      telegram_messages: path.join(this.cacheDir, 'telegram_messages.json'),
      digest_splits: path.join(this.cacheDir, 'digest_splits.json'),
      messages: path.join(this.cacheDir, 'messages.json'),
      event_type_classification: path.join(this.cacheDir, 'event_type_classification.json'),
      matching_interests: path.join(this.cacheDir, 'matching_interests.json'),
      scheduled_events: path.join(this.cacheDir, 'scheduled_events.json'),
      event_locations: path.join(this.cacheDir, 'event_locations.json'),
      events: path.join(this.cacheDir, 'events.json'),
    };
    this.cache = this.loadCache();
  }

  private loadCache(): {
    telegram_messages: Record<string, SourceMessage[]>;
    digest_splits: Record<string, string[]>;
    messages: Record<string, CachedEventDetection>;
    event_type_classification: Record<string, EventTypeClassification>;
    matching_interests: Record<string, InterestMatch[]>;
    scheduled_events: Record<string, CachedSchedule | null>;
    event_locations: Record<string, EventLocation | null>;
    events: Record<string, DigestEventDescription>;
  } {
    try {
      if (!fs.existsSync(this.cacheDir)) {
        fs.mkdirSync(this.cacheDir, { recursive: true });
      }
    } catch (error) {
      this.logger.error('Failed to create cache directory, starting with in-memory cache only', error);
    }

    return {
      telegram_messages: this.loadCacheFile('telegram_messages', {}),
      digest_splits: this.loadCacheFile('digest_splits', {}),
      messages: this.loadCacheFile('messages', {}),
      event_type_classification: this.loadCacheFile('event_type_classification', {}),
      matching_interests: this.loadCacheFile('matching_interests', {}),
      scheduled_events: this.loadCacheFile('scheduled_events', {}),
      event_locations: this.loadCacheFile('event_locations', {}),
      events: this.loadCacheFile('events', {}),
    };
  }

  private loadCacheFile<T>(storeName: keyof typeof this.cacheFiles, defaultValue: T): T {
    try {
      const filePath = this.cacheFiles[storeName];
      if (fs.existsSync(filePath)) {
        const data = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(data);

        // Entries written before the confidence score was kept are bare
        // booleans. They are read as a verdict with no score, which means a
        // legacy discard cannot be re-judged against a lowered threshold —
        // the score that would allow it was never stored.
        if (storeName === 'messages') {
          const converted: Record<string, CachedEventDetection> = {};
          for (const [key, value] of Object.entries(parsed)) {
            converted[key] = typeof value === 'boolean' ? { isEvent: value } : (value as CachedEventDetection);
          }
          return converted as T;
        }

        // Convert serialized dates back to Date objects for scheduled_events.
        // Entries written before time-unknown support are bare ISO strings and
        // are read as fully-timed, which is what they were.
        if (storeName === 'scheduled_events') {
          const converted: Record<string, CachedSchedule | null> = {};
          for (const [key, value] of Object.entries(parsed)) {
            if (value === null) {
              converted[key] = null;
            } else if (typeof value === 'string') {
              converted[key] = { datetime: new Date(value), timeKnown: true };
            } else {
              const entry = value as { datetime: string; timeKnown?: boolean };
              converted[key] = { datetime: new Date(entry.datetime), timeKnown: entry.timeKnown !== false };
            }
          }
          return converted as T;
        }

        // Convert serialized dates back to Date objects for telegram_messages
        if (storeName === 'telegram_messages') {
          const converted: Record<string, SourceMessage[]> = {};
          for (const [key, messages] of Object.entries(parsed)) {
            converted[key] = (messages as any[]).map((msg: any) => ({
              ...msg,
              timestamp: new Date(msg.timestamp),
            }));
          }
          return converted as T;
        }

        return parsed;
      }
    } catch (error) {
      this.logger.error(`Failed to load cache file ${storeName}.json (starting fresh)`, error);
    }
    return defaultValue;
  }

  private saveCacheFile(storeName: keyof typeof this.cacheFiles): void {
    const filePath = this.cacheFiles[storeName];
    const tempFilePath = filePath + '.tmp';

    try {
      // Write to temporary file first
      fs.writeFileSync(tempFilePath, JSON.stringify(this.cache[storeName], null, 2));

      // Atomic rename (overwrites destination if it exists)
      fs.renameSync(tempFilePath, filePath);
    } catch (error) {
      // Clean up temp file if it exists
      try {
        if (fs.existsSync(tempFilePath)) {
          fs.unlinkSync(tempFilePath);
        }
      } catch (cleanupError) {
        // Log cleanup errors for diagnostics but don't fail
        this.logger.error(`Failed to clean up temp file ${tempFilePath}`, cleanupError);
      }

      this.logger.error(`Failed to save ${storeName} cache`, error);
      throw new Error(`Cache save failed for ${storeName}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Public method to manually save cache when batching updates
  public save(): void {
    const stores: Array<keyof typeof this.cacheFiles> = [
      'telegram_messages',
      'digest_splits',
      'messages',
      'event_type_classification',
      'matching_interests',
      'scheduled_events',
      'event_locations',
      'events',
    ];
    const errors: string[] = [];

    for (const store of stores) {
      try {
        this.saveCacheFile(store);
      } catch (error) {
        errors.push(`${store}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (errors.length > 0) {
      this.logger.error('Some cache stores failed to save:', errors.join('; '));
      throw new Error(`Cache save failed for ${errors.length} store(s): ${errors.join('; ')}`);
    }
  }

  // Telegram messages caching (step 1)
  getCachedMessages(sourceName: string): SourceMessage[] | undefined {
    return this.cache.telegram_messages[sourceName];
  }

  cacheMessages(sourceName: string, messages: SourceMessage[], autoSave: boolean = true): void {
    this.cache.telegram_messages[sourceName] = messages;
    if (autoSave) {
      try {
        this.saveCacheFile('telegram_messages');
      } catch (error) {
        // Error already logged in saveCacheFile, re-throw to notify caller
        throw error;
      }
    }
  }

  getLastMessageTimestamp(sourceName: string): Date | undefined {
    const cachedMessages = this.getCachedMessages(sourceName);
    if (!cachedMessages || cachedMessages.length === 0) {
      return undefined;
    }
    // Messages are assumed to be sorted by timestamp, return the last one
    const lastMessage = cachedMessages[cachedMessages.length - 1];
    return lastMessage?.timestamp;
  }

  /** Scopes a key to the model + reasoning effort that produced the cached result */
  private variantKey(store: keyof CacheVariant['steps'], baseKey: string): string {
    return `${baseKey}|ai:${this.variantHashes[store]}`;
  }

  // Digest splitting (step 3)
  //
  // An empty array is a real answer — "the model read this and it is not a
  // digest" — and is distinct from undefined, "never asked". Without that
  // distinction every non-digest among the candidates would be re-sent to the
  // model on every run, and the gate deliberately over-selects candidates.
  getDigestSplitCache(messageLink: string): string[] | undefined {
    return this.cache.digest_splits[this.variantKey('digest_splits', messageLink)];
  }

  cacheDigestSplit(messageLink: string, fragments: string[], autoSave: boolean = true): void {
    this.cache.digest_splits[this.variantKey('digest_splits', messageLink)] = fragments;
    if (autoSave) {
      try {
        this.saveCacheFile('digest_splits');
      } catch (error) {
        // Error already logged in saveCacheFile, re-throw to notify caller
        throw error;
      }
    }
  }

  // Event message detection (step 4)
  getEventDetectionCache(messageLink: string): CachedEventDetection | undefined {
    return this.cache.messages[this.variantKey('messages', messageLink)];
  }

  cacheEventDetection(messageLink: string, detection: CachedEventDetection, autoSave: boolean = true): void {
    this.cache.messages[this.variantKey('messages', messageLink)] = detection;
    if (autoSave) {
      try {
        this.saveCacheFile('messages');
      } catch (error) {
        // Error already logged in saveCacheFile, re-throw to notify caller
        throw error;
      }
    }
  }

  // Interest matching (step 8)
  getMatchingInterestsCache(messageLink: string, userInterests: string[]): InterestMatch[] | undefined {
    const cacheKey = this.createListScopedKey('matching_interests', messageLink, 'interests', userInterests);
    return this.cache.matching_interests[cacheKey];
  }

  cacheMatchingInterests(
    messageLink: string,
    interests: InterestMatch[],
    userInterests: string[],
    autoSave: boolean = true
  ): void {
    const cacheKey = this.createListScopedKey('matching_interests', messageLink, 'interests', userInterests);
    this.cache.matching_interests[cacheKey] = interests;
    if (autoSave) {
      try {
        this.saveCacheFile('matching_interests');
      } catch (error) {
        // Error already logged in saveCacheFile, re-throw to notify caller
        throw error;
      }
    }
  }

  /**
   * Scopes a key to a configured list the model was shown. Interests and
   * locations are both fed into their prompt, so a cached answer is only valid
   * for the list that produced it — unlike a threshold, which is applied on read.
   */
  private createListScopedKey(
    store: keyof CacheVariant['steps'],
    messageLink: string,
    label: string,
    values: string[]
  ): string {
    // Normalize: lowercase and sort alphabetically, so reordering the list in
    // the config does not invalidate the cache
    const normalized = values
      .map((value) => value.toLowerCase().trim())
      .sort()
      .join(',');

    // Hash the normalized list for shorter, consistent cache keys
    const preferencesHash = this.hashPreferences(normalized);
    return this.variantKey(store, `${messageLink}|${label}:${preferencesHash}`);
  }

  // Location extraction and filtering (step 7)
  getEventLocationCache(messageLink: string, locationFilter: string[]): EventLocation | null | undefined {
    return this.cache.event_locations[
      this.createListScopedKey('event_locations', messageLink, 'locations', locationFilter)
    ];
  }

  cacheEventLocation(
    messageLink: string,
    location: EventLocation | null,
    locationFilter: string[],
    autoSave: boolean = true
  ): void {
    const cacheKey = this.createListScopedKey('event_locations', messageLink, 'locations', locationFilter);
    this.cache.event_locations[cacheKey] = location;
    if (autoSave) {
      try {
        this.saveCacheFile('event_locations');
      } catch (error) {
        // Error already logged in saveCacheFile, re-throw to notify caller
        throw error;
      }
    }
  }

  // Schedule filtering (datetime extraction) (step 6)
  getScheduledEventCache(messageLink: string): CachedSchedule | null | undefined {
    return this.cache.scheduled_events[this.variantKey('scheduled_events', messageLink)];
  }

  cacheScheduledEvent(messageLink: string, schedule: CachedSchedule | null, autoSave: boolean = true): void {
    this.cache.scheduled_events[this.variantKey('scheduled_events', messageLink)] = schedule;
    if (autoSave) {
      try {
        this.saveCacheFile('scheduled_events');
      } catch (error) {
        // Error already logged in saveCacheFile, re-throw to notify caller
        throw error;
      }
    }
  }

  // Event conversion (step 10)
  getConvertedEventCache(messageLink: string, userInterests: string[]): DigestEventDescription | undefined {
    const cacheKey = this.createListScopedKey('events', messageLink, 'interests', userInterests);
    return this.cache.events[cacheKey];
  }

  cacheConvertedEvent(
    messageLink: string,
    event: DigestEventDescription,
    userInterests: string[],
    autoSave: boolean = true
  ): void {
    const cacheKey = this.createListScopedKey('events', messageLink, 'interests', userInterests);
    this.cache.events[cacheKey] = event;
    if (autoSave) {
      try {
        this.saveCacheFile('events');
      } catch (error) {
        // Error already logged in saveCacheFile, re-throw to notify caller
        throw error;
      }
    }
  }

  // Cache statistics
  getStats(): {
    telegram_messages_cached: number;
    digest_splits_cached: number;
    messages_cached: number;
    event_type_classification_cached: number;
    matching_interests_cached: number;
    scheduled_events_cached: number;
    event_locations_cached: number;
    events_cached: number;
    total_cached: number;
  } {
    const telegramMessagesCount = Object.values(this.cache.telegram_messages).reduce(
      (sum, msgs) => sum + msgs.length,
      0
    );
    return {
      telegram_messages_cached: telegramMessagesCount,
      digest_splits_cached: Object.keys(this.cache.digest_splits).length,
      messages_cached: Object.keys(this.cache.messages).length,
      event_type_classification_cached: Object.keys(this.cache.event_type_classification).length,
      matching_interests_cached: Object.keys(this.cache.matching_interests).length,
      scheduled_events_cached: Object.keys(this.cache.scheduled_events).length,
      event_locations_cached: Object.keys(this.cache.event_locations).length,
      events_cached: Object.keys(this.cache.events).length,
      total_cached:
        telegramMessagesCount +
        Object.keys(this.cache.digest_splits).length +
        Object.keys(this.cache.messages).length +
        Object.keys(this.cache.event_type_classification).length +
        Object.keys(this.cache.matching_interests).length +
        Object.keys(this.cache.scheduled_events).length +
        Object.keys(this.cache.event_locations).length +
        Object.keys(this.cache.events).length,
    };
  }

  // Event type classification (step 5)
  getEventTypeCache(messageLink: string): EventTypeClassification | undefined {
    return this.cache.event_type_classification[this.variantKey('event_type_classification', messageLink)];
  }

  cacheEventType(messageLink: string, classification: EventTypeClassification, autoSave: boolean = true): void {
    this.cache.event_type_classification[this.variantKey('event_type_classification', messageLink)] = classification;
    if (autoSave) {
      try {
        this.saveCacheFile('event_type_classification');
      } catch (error) {
        // Error already logged in saveCacheFile, re-throw to notify caller
        throw error;
      }
    }
  }

  // Create hash for preferences (interests/timeslots) for shorter cache keys
  private hashPreferences(preferences: string): string {
    return crypto.createHash('sha256').update(preferences).digest('hex').substring(0, 16);
  }
}
