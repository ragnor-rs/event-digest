import { SourceMessage } from '../entities';

/**
 * Interface for message source operations (e.g., Telegram, Slack, Discord)
 * This allows the application layer to remain independent of specific messaging platforms
 */
export interface IMessageSource {
  /**
   * Connect to the message source
   */
  connect(): Promise<void>;

  /**
   * Fetch messages from configured groups and channels
   * @param groupsToParse List of group identifiers to fetch from
   * @param channelsToParse List of channel identifiers to fetch from
   * @param maxGroupMessages Maximum messages to fetch per group
   * @param maxChannelMessages Maximum messages to fetch per channel
   * @returns Array of source messages
   */
  fetchMessages(
    groupsToParse: string[],
    channelsToParse: string[],
    maxGroupMessages: number,
    maxChannelMessages: number
  ): Promise<SourceMessage[]>;

  /**
   * Send a message to a specified recipient.
   *
   * The message is treated as HTML, so a caller interpolating text it does not
   * control must escape `&`, `<` and `>` first — see `presentation/html-escape.ts`.
   * This is what lets a reporter hide a long URL behind a short label.
   *
   * @param recipient Identifier of the recipient (e.g., username, chat ID)
   * @param message Message content to send, as HTML
   */
  sendMessage(recipient: string, message: string): Promise<void>;

  /**
   * A stable id for a recipient: every spelling of a recipient that
   * `sendMessage` would deliver to the same place maps to one id. What counts as
   * the same place is the source's own rule, so callers never parse a recipient.
   */
  recipientId(recipient: string): string;

  /**
   * Disconnect from the message source
   */
  disconnect(): Promise<void>;
}
