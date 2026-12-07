/**
 * The record of which events have already been delivered to which recipient.
 *
 * Both are opaque ids assigned outside the domain: an event is known by the
 * `originId` of every message announcing it, a recipient by the id
 * `IMessageSource.recipientId` gives it. Nothing here compares content, so a
 * message whose origin this record has not seen is a new event.
 */
export interface IReportedEvents {
  /** True when any of `originIds` has already been delivered to `recipientId`. */
  isReported(recipientId: string, originIds: string[]): boolean;

  /**
   * Record `originIds` as delivered to `recipientId`. Throws if the record
   * cannot be saved, so a lost write is not mistaken for a delivered one.
   */
  markReported(recipientId: string, originIds: string[]): void;
}
