import dotenv from 'dotenv';

dotenv.config();

import { EventPipeline } from './application';
import { parseArgs, getStepReasoningEffort } from './config';
import { OpenAIClient, Cache, TelegramClient, GPT_MODEL, ReportedEventsStore } from './data';
import { EventPrinter, EventSender, IEventReporter } from './presentation';
import { Logger, DebugWriter } from './shared';

function validateEnvironmentVariables(): void {
  const requiredVars = ['OPENAI_API_KEY', 'TELEGRAM_API_ID', 'TELEGRAM_API_HASH', 'TELEGRAM_PHONE_NUMBER'];

  const missingVars = requiredVars.filter((varName) => !process.env[varName]);

  if (missingVars.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missingVars.join(', ')}\n` +
        'Please create a .env file with these variables. See .env.example for reference.'
    );
  }
}

async function main() {
  const logger = new Logger(false);
  let messageSource: TelegramClient | undefined;

  try {
    validateEnvironmentVariables();
    const config = parseArgs();

    logger.setVerbose(config.verboseLogging);
    // Scope cached GPT results to the model, reasoning effort and prompt that
    // produced them, so changing any of these re-runs only the affected step
    // instead of serving answers from a previous configuration.
    const cache = new Cache(logger, {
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
    });
    const openaiClient = new OpenAIClient(logger);
    messageSource = new TelegramClient(cache, logger);
    const debugWriter = new DebugWriter(logger);

    // Connect to Telegram
    await messageSource.connect();
    logger.log('');

    const pipeline = new EventPipeline(config, openaiClient, cache, messageSource, debugWriter, logger);
    const events = await pipeline.execute();

    // Create appropriate event reporter based on configuration
    const eventReporter: IEventReporter = config.sendEventsRecipient
      ? new EventSender(config, messageSource, new ReportedEventsStore(), logger)
      : new EventPrinter();

    // Report events using the configured reporter
    await eventReporter.report(events);
    logger.log('');
  } catch (error) {
    logger.error('Fatal error:', error instanceof Error ? error : new Error(String(error)));
    process.exit(1);
  } finally {
    // Always disconnect from Telegram if connected
    if (messageSource) {
      try {
        await messageSource.disconnect();
      } catch (error) {
        logger.error('Telegram disconnect failed:', error);
      }
    }
  }
}

main();
