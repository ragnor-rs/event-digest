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
