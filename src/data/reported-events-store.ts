import fs from 'fs';
import path from 'path';

import { IReportedEvents } from '../domain/interfaces';

/** recipient id -> origin id -> ISO time it was first delivered */
type ReportedEventsFile = Record<string, Record<string, string>>;

/**
 * Persists the events already delivered to each recipient in
 * `.cache/reported_events.json`.
 *
 * Knows nothing about any source or destination: recipients and events arrive
 * as the opaque ids the message source assigned them, and are stored as given.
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

  isReported(recipientId: string, originIds: string[]): boolean {
    const delivered = this.record[recipientId];
    return delivered !== undefined && originIds.some((id) => id in delivered);
  }

  markReported(recipientId: string, originIds: string[]): void {
    const delivered = (this.record[recipientId] ??= {});
    const now = new Date().toISOString();
    let changed = false;
    for (const id of originIds) {
      if (!(id in delivered)) {
        delivered[id] = now;
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(this.filePath, JSON.stringify(this.record, null, 2));
    }
  }
}
