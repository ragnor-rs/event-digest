/**
 * Event detection (step 4) eval: runs the step over labelled fixtures and
 * reports its precision and recall at the configured confidence threshold.
 *
 * Runs on demand and never in CI: it spends tokens, and the fixtures live
 * outside the repository (see `fixtures.ts`). Configuration is the pipeline's
 * own — `config.yaml`, `--config=` and the CLI overrides — so the prompt, the
 * reasoning effort and the threshold are whatever a digest run would use, and
 * `--event-detection-reasoning-effort` or `--min-event-detection-confidence`
 * retune them for one run.
 *
 * Results are cached under the key the pipeline uses (model + effort + prompt),
 * in the fixtures directory rather than the pipeline's `.cache`. A rerun with
 * nothing changed makes no model calls; a new effort pays only for itself; and
 * since the threshold is applied on read, retuning it makes none.
 */
import * as path from 'node:path';

import dotenv from 'dotenv';

import { fixturesDir, loadDetectionFixtures } from './fixtures';
import { buildCacheVariant } from '../../src/cache-variant';
import { parseArgs, getStepReasoningEffort } from '../../src/config';
import { Cache } from '../../src/data/cache';
import { GPT_MODEL, OpenAIClient } from '../../src/data/openai-client';
import { SourceMessage } from '../../src/domain/entities';
import { AICallOptions, IAIClient } from '../../src/domain/interfaces';
import { detectEventAnnouncements } from '../../src/domain/services/event-detector';
import { Logger } from '../../src/shared/logger';
import { ratio } from '../metrics';

/** Fewer than this and the figures are too coarse to compare two configurations by. */
const MIN_FIXTURES = 100;

/**
 * Counts the model calls a run makes, which is the evidence that a cached rerun
 * cost nothing. The real client is built on the first call, so a fully cached
 * run needs no API key at all.
 */
class CountingClient implements IAIClient {
  calls = 0;
  private inner: OpenAIClient | undefined;

  constructor(private logger: Logger) {}

  async call(prompt: string, options?: AICallOptions): Promise<string | undefined> {
    this.calls++;
    this.inner ??= new OpenAIClient(this.logger);
    return this.inner.call(prompt, options);
  }
}

function formatRatio(hits: number, total: number): string {
  const value = ratio({ hits, total });
  return `${value === undefined ? 'n/a' : value.toFixed(3)} (${hits}/${total})`;
}

async function main(): Promise<void> {
  dotenv.config();
  const config = parseArgs();
  const dir = fixturesDir();
  const fixtures = loadDetectionFixtures(dir);

  const announcements = fixtures.filter((f) => f.event).length;
  const others = fixtures.length - announcements;
  if (fixtures.length < MIN_FIXTURES || announcements === 0 || others === 0) {
    throw new Error(
      `The detection fixtures hold ${fixtures.length} messages (${announcements} announcements, ${others} not); ` +
        `at least ${MIN_FIXTURES} are needed, with both kinds among them.`
    );
  }

  const logger = new Logger(false);
  const cache = new Cache(logger, buildCacheVariant(config), path.join(dir, 'cache'));
  const client = new CountingClient(logger);

  const messages: SourceMessage[] = fixtures.map((f) => ({
    timestamp: new Date(f.timestamp),
    content: f.content,
    link: f.link,
    originId: f.link,
  }));
  const detected = await detectEventAnnouncements(messages, config, client, cache, [], logger);
  const detectedLinks = new Set(detected.map((event) => event.message.link));

  const truePositives = fixtures.filter((f) => f.event && detectedLinks.has(f.link));
  const falsePositives = fixtures.filter((f) => !f.event && detectedLinks.has(f.link));
  const falseNegatives = fixtures.filter((f) => f.event && !detectedLinks.has(f.link));

  console.log(`\nEvent detection — ${fixtures.length} fixtures (${announcements} announcements, ${others} not)`);
  console.log(`  model: ${GPT_MODEL}`);
  console.log(`  reasoning effort: ${getStepReasoningEffort(config, 'eventDetection')}`);
  console.log(`  threshold: ${config.minEventDetectionConfidence}`);
  console.log(`  precision: ${formatRatio(truePositives.length, detectedLinks.size)}`);
  console.log(`  recall: ${formatRatio(truePositives.length, announcements)}`);
  console.log(`  model calls: ${client.calls}`);
  for (const f of falsePositives) {
    console.log(`  false positive: ${f.link}`);
  }
  for (const f of falseNegatives) {
    console.log(`  false negative: ${f.link}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
