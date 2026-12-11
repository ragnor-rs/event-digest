import { Config } from '../config/types';
import { DigestEvent, SourceMessage } from '../domain/entities';
import { IAIClient, ICache, IMessageSource } from '../domain/interfaces';
import {
  filterByEventCues,
  splitEventDigests,
  detectEventAnnouncements,
  classifyEventTypes,
  filterBySchedule,
  filterByLocation,
  filterByInterests,
  deduplicateEvents,
  describeEvents,
} from '../domain/services';
import { Logger, DebugWriter } from '../shared';
import {
  DebugDigestSplittingEntry,
  DebugEventDetectionEntry,
  DebugTypeClassificationEntry,
  DebugScheduleFilteringEntry,
  DebugLocationFilteringEntry,
  DebugInterestMatchingEntry,
  DebugEventDescriptionEntry,
} from '../shared/types';

/**
 * The steps whose output an observer is shown, numbered as the pipeline logs
 * them. Step 1's output is the fetched window, and every later step's is what
 * survived it.
 */
export type PipelineStep = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface PipelineOptions {
  /**
   * The moment the run stands at, which step 6 dates relative posts against and
   * drops past events by. The real clock unless pinned, as an eval over a fixed
   * message window pins it to that window's end.
   */
  now?: Date;
  /**
   * Shown each step's output as it completes: the messages after steps 1-3, the
   * surviving events after 4-10. Lets a caller name the step an event left at.
   */
  onStepOutput?: (step: PipelineStep, output: SourceMessage[] | DigestEvent[]) => void;
}

export class EventPipeline {
  constructor(
    private config: Config,
    private aiClient: IAIClient,
    private cache: ICache,
    private messageSource: IMessageSource,
    private debugWriter: DebugWriter,
    private logger: Logger,
    private options: PipelineOptions = {}
  ) {}

  private report(step: PipelineStep, output: SourceMessage[] | DigestEvent[]): void {
    this.options.onStepOutput?.(step, output);
  }

  async execute(): Promise<DigestEvent[]> {
    try {
      // Step 1: Fetch messages from message source
      this.logger.log('Step 1/10: Fetching messages from message source...');
      const allMessages = await this.messageSource.fetchMessages(
        this.config.groupsToParse,
        this.config.channelsToParse,
        this.config.maxGroupMessages,
        this.config.maxChannelMessages
      );
      this.report(1, allMessages);
      this.logger.log('');

      // Step 2: Filter by event cues
      this.logger.log(`Step 2/10: Filtering ${allMessages.length} messages by event cues...`);
      const eventCueMessages = await filterByEventCues(allMessages, this.config, this.logger);
      this.report(2, eventCueMessages);
      this.logger.log('');

      // Step 3: Split roundup posts into one message per event, so detection is
      // not handed a message that holds six announcements and discards all of them
      this.logger.log(`Step 3/10: Splitting event digests among ${eventCueMessages.length} messages...`);
      const debugDigestSplitting: DebugDigestSplittingEntry[] = [];
      const splitMessages = await splitEventDigests(
        eventCueMessages,
        this.config,
        this.aiClient,
        this.cache,
        debugDigestSplitting,
        this.logger
      );
      this.report(3, splitMessages);
      if (this.config.writeDebugFiles) {
        this.debugWriter.writeDigestSplitting(debugDigestSplitting);
      }
      this.logger.log('');

      // Step 4: Detect event announcements
      this.logger.log(`Step 4/10: Detecting event announcements from ${splitMessages.length} messages...`);
      const debugEventDetection: DebugEventDetectionEntry[] = [];
      const events = await detectEventAnnouncements(
        splitMessages,
        this.config,
        this.aiClient,
        this.cache,
        debugEventDetection,
        this.logger
      );
      this.report(4, events);
      if (this.config.writeDebugFiles) {
        this.debugWriter.writeEventDetection(debugEventDetection);
      }
      this.logger.log('');

      // Step 5: Classify event types (offline/online/hybrid)
      this.logger.log(`Step 5/10: Classifying event types for ${events.length} events...`);
      const debugTypeClassification: DebugTypeClassificationEntry[] = [];
      const classifiedEvents = await classifyEventTypes(
        events,
        this.config,
        this.aiClient,
        this.cache,
        debugTypeClassification,
        this.logger
      );
      this.report(5, classifiedEvents);
      debugTypeClassification.forEach((entry) => this.debugWriter.addTypeClassificationEntry(entry));
      this.logger.log('');

      // Step 6: Filter by schedule
      this.logger.log(`Step 6/10: Filtering ${classifiedEvents.length} events by schedule and availability...`);
      const debugScheduleFiltering: DebugScheduleFilteringEntry[] = [];
      const scheduledEvents = await filterBySchedule(
        classifiedEvents,
        this.config,
        this.aiClient,
        this.cache,
        debugScheduleFiltering,
        this.logger,
        this.options.now
      );
      this.report(6, scheduledEvents);
      debugScheduleFiltering.forEach((entry) => this.debugWriter.addScheduleFilteringEntry(entry));
      this.logger.log('');

      // Step 7: Extract the venue and drop events outside the wanted locations,
      // before interest matching and description spend AI calls on them
      this.logger.log(`Step 7/10: Filtering ${scheduledEvents.length} events by location...`);
      const debugLocationFiltering: DebugLocationFilteringEntry[] = [];
      const locatedEvents = await filterByLocation(
        scheduledEvents,
        this.config,
        this.aiClient,
        this.cache,
        debugLocationFiltering,
        this.logger
      );
      this.report(7, locatedEvents);
      debugLocationFiltering.forEach((entry) => this.debugWriter.addLocationFilteringEntry(entry));
      this.logger.log('');

      // Step 8: Match to user interests
      this.logger.log(`Step 8/10: Matching ${locatedEvents.length} events to user interests...`);
      const debugInterestMatching: DebugInterestMatchingEntry[] = [];
      const matchedEvents = await filterByInterests(
        locatedEvents,
        this.config,
        this.aiClient,
        this.cache,
        debugInterestMatching,
        this.logger
      );
      this.report(8, matchedEvents);
      debugInterestMatching.forEach((entry) => this.debugWriter.addInterestMatchingEntry(entry));
      this.logger.log('');

      // Step 9: Collapse the same event announced by multiple sources, before the
      // describer spends AI calls on copies that are about to be merged away
      this.logger.log(`Step 9/10: Deduplicating ${matchedEvents.length} events...`);
      const uniqueEvents = await deduplicateEvents(matchedEvents, this.config, this.logger);
      this.report(9, uniqueEvents);
      this.logger.log('');

      // Step 10: Generate event descriptions
      this.logger.log(`Step 10/10: Generating descriptions for ${uniqueEvents.length} events...`);
      const debugEventDescription: DebugEventDescriptionEntry[] = [];
      const describedEvents = await describeEvents(
        uniqueEvents,
        this.config,
        this.aiClient,
        this.cache,
        debugEventDescription,
        this.logger
      );
      this.report(10, describedEvents);
      debugEventDescription.forEach((entry) => this.debugWriter.addEventDescriptionEntry(entry));
      this.logger.log('');

      // Write debug files if enabled
      if (this.config.writeDebugFiles) {
        this.debugWriter.writeAll();
        this.logger.log('');
      }

      return describedEvents;
    } catch (error) {
      this.logger.error('Pipeline execution failed:', error);
      throw error;
    } finally {
      // Save cache before cleanup
      try {
        this.cache.save();
      } catch (error) {
        this.logger.error('Cache save failed:', error);
      }
    }
  }
}
