/**
 * The record of which events have already been delivered to which recipient.
 *
 * An event is identified by the links of the posts announcing it — its own
 * announcement plus every posting deduplication folded into it — and never by
 * its content: a post this record has not seen is a new event.
 */
export interface IReportedEvents {
  /** True when any of `links` has already been delivered to `recipient`. */
  isReported(recipient: string, links: string[]): boolean;

  /**
   * Record `links` as delivered to `recipient`. Throws if the record cannot be
   * saved, so a lost write is not mistaken for a delivered one.
   */
  markReported(recipient: string, links: string[]): void;
}
