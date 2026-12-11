import { Config, getStepReasoningEffort } from './config';
import { CacheVariant } from './data/cache';
import { GPT_MODEL } from './data/openai-client';

/**
 * The variant a configuration's GPT results are cached under. The pipeline and
 * the model evals both build it here, so an eval's results are keyed exactly as
 * the pipeline's would be for the same model, effort and prompt.
 *
 * It sits beside the bootstrap rather than in `data/cache.ts` because it reads
 * configuration, and the data layer does not depend on the config layer.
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
