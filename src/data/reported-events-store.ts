import fs from 'fs';
import path from 'path';

import { IReportedEvents } from '../domain/interfaces';

/** recipient -> post link -> ISO time it was first delivered */
type ReportedEventsFile = Record<string, Record<string, string>>;

/**
 * Persists the events already delivered to each recipient in
 * `.cache/reported_events.json`.
 *
 * This is state, not a cache: deleting it makes every event in the fetched
 * message window look undelivered, and the next run sends them all again.
 */
export class ReportedEventsStore implements IReportedEvents {
  private filePath: string;
  private record: ReportedEventsFile;

  constructor(cacheDir: string = path.join(process.cwd(), '.cache')) {
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
    this.filePath = path.join(cacheDir, 'reported_events.json');
    this.record = fs.existsSync(this.filePath) ? JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) : {};
  }

  isReported(recipient: string, links: string[]): boolean {
    const delivered = this.record[recipientKey(recipient)];
    return delivered !== undefined && links.some((link) => link in delivered);
  }

  markReported(recipient: string, links: string[]): void {
    const key = recipientKey(recipient);
    const delivered = (this.record[key] ??= {});
    const now = new Date().toISOString();
    let changed = false;
    for (const link of links) {
      if (!(link in delivered)) {
        delivered[link] = now;
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(this.filePath, JSON.stringify(this.record, null, 2));
    }
  }
}

/**
 * One key per chat the sender would reach: Telegram usernames are
 * case-insensitive, and `TelegramClient.sendMessage` drops a leading "@", so
 * "@Me", "@me" and "me" are one recipient.
 */
function recipientKey(recipient: string): string {
  return recipient.trim().replace(/^@/, '').toLowerCase();
}
