import * as crypto from 'node:crypto';

import { OpenAIClient } from '../../src/data/openai-client';
import { AICallOptions, IAIClient } from '../../src/domain/interfaces';
import { Logger } from '../../src/shared/logger';
import { ratio } from '../metrics';

/** Fewer than this and a model eval's figures are too coarse to compare two configurations by. */
export const MIN_FIXTURES = 100;

/**
 * Counts the model calls a run makes, which is the evidence that a cached rerun
 * cost nothing. The real client is built on the first call, so a fully cached
 * run needs no API key at all.
 */
export class CountingClient implements IAIClient {
  calls = 0;
  private inner: OpenAIClient | undefined;

  constructor(private logger: Logger) {}

  async call(prompt: string, options?: AICallOptions): Promise<string | undefined> {
    this.calls++;
    this.inner ??= new OpenAIClient(this.logger);
    return this.inner.call(prompt, options);
  }
}

/**
 * The link a fixture is run and cached under: its own, scoped to a digest of
 * every fixture field the step's prompt is built from. A step keys its
 * cache on the link and not on the text, so without the scope a fixture
 * corrected after a run — its text, the day it was taken — would be served the
 * answer to the text it no longer holds, and never re-judged. Step 7 does key
 * on the source and the roundup as well; scoping them here too is harmless and
 * keeps one rule for every step.
 */
export function runLink(link: string, promptInputs: Array<string | undefined>): string {
  const digest = crypto.createHash('sha256').update(JSON.stringify(promptInputs)).digest('hex').slice(0, 12);
  return `${link}@${digest}`;
}

export function formatRatio(hits: number, total: number): string {
  const value = ratio({ hits, total });
  return `${value === undefined ? 'n/a' : value.toFixed(3)} (${hits}/${total})`;
}

/** Runs an eval's entry point, printing a failure as one line and exiting non-zero. */
export function runEval(main: () => Promise<void>): void {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
