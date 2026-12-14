import fs from 'fs';
import path from 'path';

import bigInt from 'big-integer';
import { TelegramClient as GramJSClient, Api } from 'telegram';
import { Username } from 'telegram/define';
import { StringSession } from 'telegram/sessions';
import { Dialog } from 'telegram/tl/custom/dialog';

import { EntityCache } from './entity-cache';
import { SourceMessage } from '../domain/entities';
import { ICache, IMessageSource } from '../domain/interfaces';
import { Logger } from '../shared/logger';
import { promptForPassword, promptForCode } from '../shared/readline-helper';

const TELEGRAM_DISCONNECT_DELAY_MS = 100; // ms to wait before disconnect

// Display-name sources are matched against this window of most-recent dialogs.
// Anything outside it is silently unfindable, so the limit is a hard ceiling on
// how many private groups can be configured by name.
const DIALOG_FETCH_LIMIT = 500;

export class TelegramClient implements IMessageSource {
  private client: GramJSClient;
  private session: StringSession;
  private sessionFile: string;
  private cache: ICache;
  private entityCache: EntityCache;
  private logger: Logger;
  private dialogs: Dialog[] | null = null;
  private unresolvedSources: string[] = [];
  private emptySources: string[] = [];

  constructor(cache: ICache, logger: Logger) {
    this.cache = cache;
    this.entityCache = new EntityCache(logger);
    this.logger = logger;

    const apiIdStr = process.env.TELEGRAM_API_ID;
    if (!apiIdStr) {
      throw new Error('TELEGRAM_API_ID environment variable is not set');
    }

    const apiId = parseInt(apiIdStr);
    if (isNaN(apiId)) {
      throw new Error(`TELEGRAM_API_ID must be a valid number, got: "${apiIdStr}"`);
    }

    const apiHash = process.env.TELEGRAM_API_HASH;
    if (!apiHash) {
      throw new Error('TELEGRAM_API_HASH environment variable is not set');
    }

    this.sessionFile = path.join(process.cwd(), '.telegram-session');
    const savedSession = this.loadSession();
    this.session = new StringSession(savedSession);
    this.client = new GramJSClient(this.session, apiId, apiHash, {
      connectionRetries: 5,
      // WebSocket over 443 instead of raw MTProto on port 80: VPNs and
      // transparent proxies intercept port 80 and reset non-HTTP traffic
      // within milliseconds of the connection opening.
      useWSS: true,
    });
  }

  private loadSession(): string {
    try {
      if (fs.existsSync(this.sessionFile)) {
        const sessionData = fs.readFileSync(this.sessionFile, 'utf-8').trim();
        if (sessionData) {
          this.logger.log('Using saved Telegram session');
          return sessionData;
        }
      }
    } catch {
      this.logger.log('No valid saved session found, will authenticate');
    }
    return '';
  }

  private saveSession(): void {
    try {
      const sessionString = this.session.save() as string;
      if (sessionString) {
        fs.writeFileSync(this.sessionFile, sessionString);
        this.logger.log('Telegram session saved');
      }
    } catch (error) {
      this.logger.error('Failed to save Telegram session', error);
    }
  }

  async connect(): Promise<void> {
    const phoneNumber = process.env.TELEGRAM_PHONE_NUMBER;
    if (!phoneNumber) {
      throw new Error('TELEGRAM_PHONE_NUMBER environment variable is not set');
    }

    await this.client.start({
      phoneNumber: async () => phoneNumber,
      password: promptForPassword,
      phoneCode: promptForCode,
      onError: (err: unknown) => {
        const errorMessage = err instanceof Error ? err.message : String(err);
        this.logger.error('Telegram authentication error:', errorMessage);
      },
    });

    // Always save session after successful connection to ensure it's persisted
    this.saveSession();
    this.logger.log('Connected to Telegram');
  }

  /**
   * Loads all user dialogs once per program run to avoid flood wait
   */
  private async loadDialogs(): Promise<Dialog[]> {
    if (this.dialogs === null) {
      const dialogList = await this.client.getDialogs({ limit: DIALOG_FETCH_LIMIT });
      this.dialogs = Array.from(dialogList);
    }
    return this.dialogs;
  }

  /**
   * Searches for a channel or group by display name among user's dialogs
   * Returns entity and actual username/ID for the first match (case-insensitive)
   */
  private async findEntityByDisplayName(
    searchName: string,
    sourceType: 'group' | 'channel'
  ): Promise<{ entity: Api.TypeEntityLike; actualName: string; displayName: string | undefined } | null> {
    try {
      // Load dialogs (cached after first call to avoid flood wait)
      const dialogs = await this.loadDialogs();

      const searchLower = searchName.toLowerCase();

      for (const dialog of dialogs) {
        const entity = dialog.entity;

        // Check if entity type matches what we're looking for
        if (!entity) continue;

        if (sourceType === 'channel' && !dialog.isChannel) continue;
        if (sourceType === 'group' && !dialog.isGroup) continue;

        // Get the display name (title)
        const title = dialog.title?.toLowerCase() || '';

        // Check if display name contains the search term
        if (title.includes(searchLower)) {
          // Get actual username or use ID
          let actualName: string;
          if (entity instanceof Api.Channel) {
            actualName = entity.username || `c/${entity.id}`;
          } else {
            actualName = `c/${entity.id}`;
          }

          let displayName: string | undefined = dialog.title;

          return { entity, actualName, displayName };
        }
      }

      return null;
    } catch (error) {
      this.logger.error(`Error searching for ${sourceType} by name`, error);
      return null;
    }
  }

  /**
   * Fetches messages from a Telegram group or channel
   *
   * Supported name formats:
   *   - @username: Direct lookup by username (requires @ prefix, fastest for public channels/groups)
   *   - "Display Name": Searches through joined dialogs (works for both public and private)
   */
  private async fetchMessagesFromSource(
    sourceName: string,
    sourceType: 'group' | 'channel',
    limit: number
  ): Promise<SourceMessage[]> {
    this.logger.verbose(`  Fetching messages from ${sourceType} ${sourceName}...`);

    // Check if name starts with @ symbol (username) or not (display name)
    const isUsername = sourceName.startsWith('@');

    let entity: Api.TypeEntityLike;
    let actualSourceName: string;
    // How this source is named to a human. The config entry is the floor; the
    // Telegram title is better when we have it, because that is where a city
    // tends to be written ("АФИША ТБИЛИСИ ДОСУГ").
    let sourceLabel: string = sourceName;

    // Determine how to fetch the entity
    if (isUsername) {
      actualSourceName = sourceName.slice(1);
      // Username provided, use cache-first lookup to avoid contacts.ResolveUsername floods.
      // A bad handle must not abort the run: this resolve happens before the fetch
      // try/catch, so one typo or deleted channel would otherwise kill every
      // remaining source.
      try {
        const resolved = await this.resolveUsername(actualSourceName as string);
        entity = resolved.entity;
        if (resolved.title) sourceLabel = resolved.title;
      } catch (error) {
        this.logger.log(
          `  ⚠ ${sourceType} "${sourceName}" could not be resolved — skipping ` +
            `(${error instanceof Error ? error.message : String(error)})`
        );
        this.unresolvedSources.push(`${sourceName} (${sourceType})`);
        return [];
      }
    } else {
      // Display name provided, search by display name
      this.logger.verbose(`    Searching by display name...`);
      const found = await this.findEntityByDisplayName(sourceName, sourceType);
      if (found) {
        entity = found.entity;
        actualSourceName = found.actualName;
        sourceLabel = found.displayName || sourceName;
        this.logger.verbose(`    Using ${sourceType}: "${found.displayName || sourceName}" → ${actualSourceName}`);
      } else {
        // Not verbose: an unresolvable source yields nothing on every run, and
        // staying quiet about it is how a dead config entry survives for months.
        this.logger.log(`  ⚠ ${sourceType} "${sourceName}" not found among your dialogs — skipping`);
        this.unresolvedSources.push(`${sourceName} (${sourceType})`);
        return [];
      }
    }

    const cacheKey = `${sourceType}:${actualSourceName}:${limit}`;
    // The chat's numeric id, which neither the config spelling nor a username
    // change can move; every originId from this source is built on it.
    const chatId = chatIdOf(entity);

    // Get cached messages
    const cachedMessages = this.cache.getCachedMessages(cacheKey) || [];

    try {
      if (cachedMessages.length > 0) {
        this.logger.verbose(`    Cache contains ${cachedMessages.length} messages`);
      }

      // Get the last cached message ID to fetch only newer messages
      let minId: number | undefined;
      if (cachedMessages.length > 0) {
        const lastCachedLink = cachedMessages[cachedMessages.length - 1].link;
        const lastCachedId = parseInt(lastCachedLink.split('/').pop() || '0');
        minId = lastCachedId;
      }

      const telegramMessages = await this.client.getMessages(entity, {
        limit: limit,
        minId: minId,
      });

      const newMessages: SourceMessage[] = [];
      for (const msg of telegramMessages) {
        if (msg.message) {
          newMessages.push({
            timestamp: new Date(msg.date * 1000),
            content: msg.message,
            link: `https://t.me/${actualSourceName}/${msg.id}`,
            originId: postOriginId(chatId, msg.id),
          });
        }
      }

      this.logger.verbose(`    Fetched ${newMessages.length} new messages`);

      // A handle read back from the entity file is an id and an access hash,
      // with no title. The channel itself rides along with every fetched post,
      // so its current title is taken from there at no extra call, and kept for
      // the runs that fetch nothing new. Only a channel with neither a stored
      // title nor a new post is asked for by id — once, when the read gives a
      // title; a read that fails or finds none stores nothing and is made
      // again on the next such run.
      if (isUsername) {
        const liveTitle =
          telegramMessages.map((msg) => titleOf(msg.chat)).find((title) => title !== undefined) ??
          (sourceLabel === sourceName ? await this.fetchTitle(entity) : undefined);
        if (liveTitle) {
          sourceLabel = liveTitle;
          this.entityCache.setTitle(actualSourceName, liveTitle);
        }
      }

      // Combine cached messages with new messages efficiently
      // Use Set for O(1) lookup to avoid duplicates
      const seenLinks = new Set(cachedMessages.map((m) => m.link));
      const uniqueNewMessages = newMessages.filter((msg) => !seenLinks.has(msg.link));

      // Combine arrays efficiently
      const allMessages = cachedMessages.concat(uniqueNewMessages);

      // Sort by timestamp (timestamp is already a Date object)
      allMessages.sort((a, b) => {
        return a.timestamp.getTime() - b.timestamp.getTime();
      });

      // Take the most recent 'limit' messages as final result
      const finalMessages = allMessages.slice(-limit);

      this.logger.verbose(`    Total messages: ${finalMessages.length}`);

      // Update cache with all unique messages for future runs
      this.cache.cacheMessages(cacheKey, allMessages);

      // Stamped after the cache write, not before: the source label is context
      // for this run, not message content, so a renamed channel leaves the
      // message store as it is and entries cached before the field existed
      // still get one. (Step 7 does key its own answers on the label.)
      return finalMessages.map((message) => ({
        ...message,
        source: sourceLabel,
        originId: originIdOf(chatId, message),
      }));
    } catch (error) {
      this.logger.error(`Error fetching from ${sourceType} ${sourceName}`, error);

      // If we have cached messages, return them with a warning
      if (cachedMessages.length > 0) {
        this.logger.log(`  Returning ${cachedMessages.length} cached messages due to fetch error`);
        return cachedMessages
          .slice(-limit)
          .map((message) => ({ ...message, source: sourceLabel, originId: originIdOf(chatId, message) }));
      }

      // If no cached messages and fetch failed, throw error
      throw new Error(
        `Failed to fetch messages from ${sourceType} ${sourceName} and no cached messages available: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  async fetchMessages(
    groupsToParse: string[],
    channelsToParse: string[],
    maxGroupMessages: number,
    maxChannelMessages: number
  ): Promise<SourceMessage[]> {
    const allMessages: SourceMessage[] = [];
    this.unresolvedSources = [];
    this.emptySources = [];

    // Process groups with higher message limit
    for (const groupName of groupsToParse) {
      const messages = await this.fetchMessagesFromSource(groupName, 'group', maxGroupMessages);
      if (messages.length === 0) this.emptySources.push(`${groupName} (group)`);
      allMessages.push(...messages);
    }

    // Process channels with separate limit
    for (const channelName of channelsToParse) {
      const messages = await this.fetchMessagesFromSource(channelName, 'channel', maxChannelMessages);
      if (messages.length === 0) this.emptySources.push(`${channelName} (channel)`);
      allMessages.push(...messages);
    }

    const sortedMessages = allMessages.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

    this.logger.log(`  Fetched ${sortedMessages.length} total messages`);
    this.reportDeadSources();

    return sortedMessages;
  }

  /**
   * Surfaces configured sources that contributed nothing this run. A source can
   * be dead for two reasons — it never resolved, or it resolved but returned no
   * messages — and both cost a slot in the config while producing no events.
   */
  private reportDeadSources(): void {
    if (this.emptySources.length === 0) return;

    this.logger.log(`  ⚠ ${this.emptySources.length} source(s) returned no messages:`);
    for (const source of this.emptySources) {
      const reason = this.unresolvedSources.includes(source) ? 'not found in dialogs' : 'resolved but empty';
      this.logger.log(`      ${source} — ${reason}`);
    }
  }

  /**
   * Telegram resolves a username case-insensitively and with or without its
   * leading "@", so "@Me", "@me" and "me" are one recipient.
   */
  recipientId(recipient: string): string {
    return bareRecipient(recipient).toLowerCase();
  }

  async sendMessage(recipient: string, message: string): Promise<void> {
    try {
      const cleanRecipient = bareRecipient(recipient);

      // Direct resolve — sendMessage runs once per recipient; the persistent
      // entity cache is only needed for the channel-fetch burst.
      const entity = await this.client.getEntity(cleanRecipient);

      // Send the message with link preview disabled. HTML parse mode lets the
      // caller hide a long URL behind a label; it also means the caller owns
      // escaping, since an unescaped "&" or "<" makes Telegram reject the send.
      await this.client.sendMessage(entity, {
        message,
        linkPreview: false,
        parseMode: 'html',
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to send message to ${recipient}: ${errorMessage}`);
    }
  }

  // Resolves a Telegram @username via persistent cache to avoid contacts.ResolveUsername
  // floods. On hit, builds an InputPeerChannel locally; on miss, calls getEntity once.
  // The title comes back with the entity either way: from Telegram on a miss,
  // and on a hit from the file, where it was kept because the peer built here
  // carries none.
  private async resolveUsername(username: string): Promise<{ entity: Api.TypeEntityLike; title?: string }> {
    const cached = this.entityCache.get(username);
    if (cached) {
      return {
        entity: new Api.InputPeerChannel({
          channelId: bigInt(cached.id),
          accessHash: bigInt(cached.accessHash),
        }),
        title: cached.title,
      };
    }

    const entity = await this.client.getEntity(username as Username);
    const title = titleOf(entity);
    const e = entity as { id?: { toString(): string }; accessHash?: { toString(): string } };
    if (e.id && e.accessHash) {
      this.entityCache.set(username, {
        id: e.id.toString(),
        accessHash: e.accessHash.toString(),
        ...(title !== undefined && { title }),
      });
    }
    return { entity, title };
  }

  /**
   * Asks Telegram for a channel's title by id. Not a username resolve, so it is
   * not the call the entity file exists to avoid. A failure costs the hint and
   * nothing else, so it is logged and the fetch carries on.
   */
  private async fetchTitle(entity: Api.TypeEntityLike): Promise<string | undefined> {
    try {
      return titleOf(await this.client.getEntity(entity));
    } catch (error) {
      this.logger.verbose(
        `    Could not read the channel title: ${error instanceof Error ? error.message : String(error)}`
      );
      return undefined;
    }
  }

  async disconnect(): Promise<void> {
    try {
      // Give a brief moment for any ongoing operations to complete
      await new Promise((resolve) => setTimeout(resolve, TELEGRAM_DISCONNECT_DELAY_MS));
      await this.client.disconnect();
      await this.client.destroy();
      this.logger.log('Disconnected from Telegram');
    } catch (error) {
      // Log errors for diagnostics, but don't throw as they're often harmless timeouts from _updateLoop
      this.logger.verbose(
        `Disconnect error (likely harmless timeout): ${error instanceof Error ? error.message : String(error)}`
      );
      this.logger.log('Disconnection completed');
    }
  }
}

/** The title of a chat as Telegram returned it, or undefined for anything that carries none. */
function titleOf(entity: unknown): string | undefined {
  const title = (entity as { title?: unknown } | null | undefined)?.title;
  return typeof title === 'string' && title !== '' ? title : undefined;
}

/** The numeric id of a resolved chat, whichever form the resolver returned. */
function chatIdOf(entity: Api.TypeEntityLike): string {
  if (entity instanceof Api.InputPeerChannel) return entity.channelId.toString();
  const id = (entity as { id?: { toString(): string } }).id;
  if (!id) throw new Error('Resolved Telegram entity carries no id');
  return id.toString();
}

/**
 * A Telegram post's origin id: its permanent `t.me/c/` URL, built on the chat's
 * numeric id rather than a username, so it survives a renamed channel and any
 * respelling of the config entry.
 */
function postOriginId(chatId: string, messageId: number): string {
  return `https://t.me/c/${chatId}/${messageId}`;
}

/**
 * Derived on the way out rather than trusted from the cache, so messages cached
 * before the field existed get one too. The message id is the last segment of
 * the link, which is how the fetch already reads it for `minId`.
 */
function originIdOf(chatId: string, message: SourceMessage): string {
  return postOriginId(chatId, parseInt(message.link.split('/').pop() || '0'));
}

/** A recipient as Telegram resolves it: trimmed, without a leading "@". */
function bareRecipient(recipient: string): string {
  return recipient.trim().replace(/^@/, '');
}
