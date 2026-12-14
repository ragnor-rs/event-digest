import fs from 'fs';
import path from 'path';

import { Logger } from '../shared/logger';

export interface CachedChannel {
  id: string;
  accessHash: string;
  /**
   * The channel's title as Telegram last gave it. Kept because a channel read
   * back from this file is only an id and an access hash, and the title is what
   * step 7 is shown as its "[posted in: ...]" hint. Absent on an entry written
   * before the field existed, until the next fetch fills it in.
   */
  title?: string;
}

/** The file the entries live in, under the cache directory. */
export const ENTITY_FILE = 'resolved_entities.json';

/** The key an entry is filed under: handles are one channel whatever their case. */
export function entityKey(username: string): string {
  return username.toLowerCase();
}

export class EntityCache {
  private filePath: string;
  private cache: Record<string, CachedChannel>;
  private logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger;
    const cacheDir = path.join(process.cwd(), '.cache');
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
    this.filePath = path.join(cacheDir, ENTITY_FILE);
    this.cache = fs.existsSync(this.filePath) ? JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) : {};
  }

  get(username: string): CachedChannel | undefined {
    return this.cache[entityKey(username)];
  }

  /** Records the title of a channel already in the file; a channel not in it is left alone. */
  setTitle(username: string, title: string): void {
    const channel = this.get(username);
    if (!channel || channel.title === title) return;
    this.set(username, { ...channel, title });
  }

  set(username: string, channel: CachedChannel): void {
    this.cache[entityKey(username)] = channel;
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2));
    } catch (error) {
      this.logger.error('Failed to save resolved_entities.json', error);
    }
  }
}
