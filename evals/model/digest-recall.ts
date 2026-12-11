/**
 * End-to-end digest recall eval: runs the whole pipeline over a frozen message
 * window and reports how many of the events its owner wants reach the final
 * digest, naming the step that discarded each one that does not.
 *
 * Runs on demand and never in CI, for the reasons `event-detection.ts` gives.
 * Configuration is the pipeline's own, so the figure is the one a digest run
 * over that window would produce. Nothing is fetched and nothing is sent: the
 * window stands in for step 1, and the message source the pipeline is handed
 * refuses to send, so no Telegram connection is ever made.
 *
 * The window is pinned in time as well as in content. The pipeline is run as of
 * the window's `now`, so step 6 dates relative posts and drops past events
 * against the moment the window was taken, not against the day the eval runs —
 * otherwise every wanted event would be "in the past" a week later.
 *
 * Every GPT step caches its answers in the fixtures directory, under a link
 * scoped to everything about the message its prompts read (`runLink`), so a
 * rerun with nothing changed makes no model calls and a corrected message is
 * re-asked. What the model never answered is the exception, by design: a step 3
 * batch it cut off, a step 7, 8 or 10 call that came back empty, and a step 10
 * event its reply left out are all left uncached and asked again on the next
 * run. The report's model-call count says when that happened.
 *
 * A wanted event counts as reaching the digest when a digest entry is its post,
 * a fragment of it holding the wanted text, or carries it among the postings
 * step 9 merged in. A merge into the wrong event would therefore count as
 * reaching it; the dedup eval is what measures those.
 */
import * as path from 'node:path';

import dotenv from 'dotenv';

import { DigestWindow, fixturesDir, loadDigestWindow, WantedEvent, WindowMessage } from './fixtures';
import { CountingClient, formatRatio, runEval, runLink } from './harness';
import { EventPipeline, PipelineStep } from '../../src/application';
import { buildCacheVariant } from '../../src/cache-variant';
import { parseArgs } from '../../src/config';
import { Cache } from '../../src/data/cache';
import { GPT_MODEL } from '../../src/data/openai-client';
import { DigestEvent, SourceMessage } from '../../src/domain/entities';
import { IMessageSource } from '../../src/domain/interfaces';
import { DebugWriter } from '../../src/shared/debug-writer';
import { Logger } from '../../src/shared/logger';

/** Fewer than this and one event moves the recall by more than five points. */
const MIN_WANTED = 20;

const STEP_NAMES: Record<PipelineStep, string> = {
  1: 'message window',
  2: 'event cue filter',
  3: 'digest splitting',
  4: 'event detection',
  5: 'event type classification',
  6: 'schedule filtering',
  7: 'location filtering',
  8: 'interest matching',
  9: 'deduplication',
  10: 'event description',
};

/** Hands the pipeline the window and refuses everything else a source does. */
class WindowSource implements IMessageSource {
  constructor(private messages: SourceMessage[]) {}

  async connect(): Promise<void> {}

  async fetchMessages(): Promise<SourceMessage[]> {
    return this.messages;
  }

  async sendMessage(): Promise<void> {
    throw new Error('The digest-recall eval sends nothing to Telegram');
  }

  recipientId(): string {
    throw new Error('The digest-recall eval has no recipient');
  }

  async disconnect(): Promise<void> {}
}

/** What one step's output holds that a wanted event is looked for in: the post each item came from, and its text. */
interface Posting {
  post: string;
  content: string;
}

async function main(): Promise<void> {
  dotenv.config();
  const config = { ...parseArgs(), writeDebugFiles: false };
  const dir = fixturesDir();
  const window: DigestWindow = loadDigestWindow(dir);
  if (window.wanted.length < MIN_WANTED) {
    throw new Error(
      `The window lists ${window.wanted.length} wanted events; at least ${MIN_WANTED} are needed for a recall worth reading`
    );
  }

  // Each message runs under a link scoped to what the steps' prompts read of
  // it, and the run's link is mapped back to the window's when scoring.
  const postOf = new Map<string, string>();
  const runMessage = (m: WindowMessage): SourceMessage => {
    const link = runLink(m.link, [m.content, m.timestamp, m.source, window.now]);
    postOf.set(link, m.link);
    return { timestamp: new Date(m.timestamp), content: m.content, link, originId: m.link, source: m.source };
  };
  const messages = window.messages.map(runMessage);
  // A step 3 fragment's link is its parent's with `#<n>` appended.
  const postingOf = (message: SourceMessage): Posting => ({
    post: postOf.get(message.link.replace(/#\d+$/, '')) ?? message.link,
    content: message.content,
  });

  const outputs = new Map<PipelineStep, Posting[]>();
  const sizes = new Map<PipelineStep, number>();
  const record = (step: PipelineStep, output: SourceMessage[] | DigestEvent[]): void => {
    sizes.set(step, output.length);
    const postings: Posting[] = [];
    for (const item of output) {
      if ('message' in item) {
        postings.push(postingOf(item.message));
        for (const duplicate of item.duplicate_sources ?? []) postings.push(postingOf(duplicate));
      } else {
        postings.push(postingOf(item));
      }
    }
    outputs.set(step, postings);
  };

  const logger = new Logger(false);
  const cache = new Cache(logger, buildCacheVariant(config), path.join(dir, 'cache'));
  const client = new CountingClient(logger);
  const pipeline = new EventPipeline(
    config,
    client,
    cache,
    new WindowSource(messages),
    new DebugWriter(logger),
    logger,
    {
      now: new Date(window.now),
      onStepOutput: record,
    }
  );
  await pipeline.execute();

  const holds = (postings: Posting[] | undefined, wanted: WantedEvent): boolean =>
    (postings ?? []).some(
      (p) =>
        p.post === wanted.link &&
        (wanted.contains === undefined || p.content.toLowerCase().includes(wanted.contains.toLowerCase()))
    );
  const steps = Object.keys(STEP_NAMES).map(Number) as PipelineStep[];
  /** The first step whose output no longer holds the event, or undefined when the digest does. */
  const discardedAt = (wanted: WantedEvent): PipelineStep | undefined =>
    steps.find((step) => !holds(outputs.get(step), wanted));

  const missing = window.wanted.map((w) => ({ wanted: w, step: discardedAt(w) })).filter((m) => m.step !== undefined);
  const reached = window.wanted.length - missing.length;

  console.log(
    `\nDigest recall — ${window.wanted.length} wanted events in a window of ${window.messages.length} messages, ` +
      `as of ${window.now}`
  );
  console.log(`  model: ${GPT_MODEL}`);
  console.log(`  per step: ${steps.map((step) => sizes.get(step) ?? 'n/a').join(' → ')}`);
  console.log(`  recall: ${formatRatio(reached, window.wanted.length)}`);
  console.log(`  model calls: ${client.calls}`);
  for (const step of steps) {
    const lost = missing.filter((m) => m.step === step).length;
    if (lost > 0) console.log(`    lost at step ${step} (${STEP_NAMES[step]}): ${lost}`);
  }
  for (const { wanted, step } of missing) {
    const what = wanted.contains === undefined ? '' : ` [${wanted.contains}]`;
    console.log(`  missing: ${wanted.link}${what} — discarded at step ${step} (${STEP_NAMES[step!]}): ${wanted.note}`);
  }
}

runEval(main);
