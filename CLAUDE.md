# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

**Build and Run:**
```bash
npm run build    # Compile TypeScript to dist/
npm run start    # Run compiled version
npm run dev      # Run with ts-node for development
npm test         # Quality evals for the steps that make no GPT calls
npm run check    # Format, lint, build and evals — what CI runs on a pull request
```

**Quality evals** (`evals/`): steps 2, 3's candidate gate and 9 are scored against labelled examples on every `npm test`, at no API cost and with no credentials. Each eval prints its metrics with the number of examples behind them, and fails when a metric drops below the floor declared beside it in its test file. The floors sit just under what was measured when the set was labelled, so they catch a loss; a change that improves a step should raise its floor in the same pull request. The data sets in `evals/data/` hold **only public-channel text** (from sources in `channelsToParse` with a public handle) because they are committed — never add a post from a group or a `c/<id>` channel. The run pins `TZ=Asia/Tbilisi`, since step 9 groups events by local calendar day.
- `cue-filter.json` (recall, and rejection of dotted times and prices taken for dates), `digest-gate.json` (precision and recall) and `dedup.json` (pairwise merge precision and recall): what each set holds, how it was labelled, where its floor came from and what the step's measured misses are is stated in the comments of the matching test file, and only there
- `event-classification.json` is not one of these: `npm test` never reads it. It holds the step 5 model eval's cases (below), under the same public-channel rule

**Model evals** (`evals/model/`): the GPT steps, scored against labelled fixtures on demand and never in CI, since they spend tokens and the fixtures include private-group messages. The fixtures and the eval's own cache live in `EVAL_FIXTURES_DIR`, outside the repository; nothing of them is committed. The one exception is the step 5 eval, whose few hand-picked cases come only from public channels and are committed in `evals/data/event-classification.json`; its cache is in `EVAL_FIXTURES_DIR` like the rest, and its cases, floors and why it holds fewer than the others' hundred are stated in the comments of `evals/model/event-classification.ts`.
```bash
npm run eval:detection:seed -- --from .cache   # Seed fixtures from the pipeline's cached step 4 verdicts, then correct the labels by hand
npm run eval:detection                         # Step 4: precision and recall at the configured threshold, the model, effort and model calls made
npm run eval:detection -- --event-detection-reasoning-effort medium   # Any pipeline CLI override applies to the run
npm run eval:classification                    # Step 5: posts stating an online format skipped as online, posts stating none kept
npm run eval:schedule:seed -- --from .cache    # Seed from cached step 6 starts: posts with a time, date-only posts and undated posts
npm run eval:schedule                          # Step 6: exact start, date-only posts marked as having no time, undated posts reported as undated
npm run eval:location:seed -- --from .cache    # Seed from cached step 7 locations: inside a configured location, outside, naming no place
npm run eval:location                          # Step 7: matched configured location (overall and per kind) at the configured threshold, and venue. Outside counts only where the model names a place and matches none; naming no place only where it answers with no place
npm run eval:interests:seed -- --from .cache   # Seed from cached step 8 matches given for today's userInterests: events the model matched and events it matched to nothing
npm run eval:interests                         # Step 8: precision and recall per interest and overall at the configured threshold, and whether each event reaches the digest at all
npm run eval:recall:seed -- --from .cache --since 2026-12-03   # Freeze the cached messages posted since that day into a window; its wanted list is written empty, for the owner to fill
npm run eval:recall                            # Whole pipeline over the window: how many wanted events reach the final digest, and the step that discarded each one that did not
```
Each eval takes the pipeline's configuration (`config.yaml`, `--config=`, CLI overrides) and caches under the key the pipeline uses (`buildCacheVariant` in `src/cache-variant.ts`), so a rerun with nothing changed makes no model calls — except for a call the model never answered (an empty reply, a step 3 batch cut off, a step 10 event left out of its reply), which is left uncached and asked again — a new reasoning effort pays only for itself, and a new threshold — applied on read — makes none. The schedule and location evals score what the step extracted, read from that cache, and not the policy applied after it (past events, timeslots, the `includeEvents…` options). Each schedule and location fixture records the day it was taken (`takenOn`) — a seed stamps the day the post went out, since that is the day a relative date in it refers to and the day its label is resolved against — and the schedule eval hands step 6 that day as the prompt's `{{TODAY_DATE}}`, so a relative date ("tomorrow at 19:00") resolves the same way whenever the eval runs; `evals/schedule-today.test.ts` holds step 6 to that on every `npm test`. Results are cached under each fixture's link scoped to the fixture fields its step's prompt is built from, so correcting a fixture's text, source or day re-asks the model. The interest fixtures name the interests each event should match by their `userInterests` text, so renaming an interest means relabelling. The recall eval's input is `digest-recall.json`, a frozen window of messages and a hand-kept list of the events its owner wants from it, each named by the post announcing it and, for a roundup, a phrase of the wanted entry (`contains`), since step 3's fragment numbers can move. It runs `EventPipeline` itself over the window through a message source that refuses to send, as of the window's `now`: the pipeline's optional `now` pins step 6's "today" and its past-event check, which would otherwise drop every wanted event a week later. Its `onStepOutput` hook is how the eval names the step a wanted event left at. A seed samples each kind of answer apart, labels each fixture with the model's cached answer as a starting point to correct by hand, and refuses to overwrite a fixtures file, which holds hand corrections

**Example Usage:**

Option 1 - YAML Configuration (Recommended):
```bash
# Copy config.example.yaml to config.yaml and customize
cp config.example.yaml config.yaml
npm run dev
```

Option 2 - Custom YAML file:
```bash
npm run dev -- --config=my-config.yaml
```

Option 3 - Command line arguments:
```bash
npm run dev -- \
  --groups "group1,group2" \
  --channels "channel1,channel2" \
  --interests "Technology,Music,Photography" \
  --timeslots "6 14:00,0 14:00" \
  --location-filter "Tbilisi" \
  --max-group-messages 200 \
  --max-channel-messages 100 \
  --skip-online-events true \
  --write-debug-files true \
  --verbose-logging false \
  --include-events-without-time true \
  --include-events-without-location true \
  --deduplicate-events true \
  --min-event-detection-confidence 0.7 \
  --min-event-classification-confidence 0.7 \
  --min-location-confidence 0.7 \
  --min-interest-confidence 0.75 \
  --event-detection-batch-size 16 \
  --event-classification-batch-size 16 \
  --schedule-extraction-batch-size 16 \
  --location-extraction-batch-size 16 \
  --event-description-batch-size 3 \
  --reasoning-effort low \
  --event-detection-reasoning-effort none \
  --send-events-recipient "@myusername" \
  --send-events-batch-size 5
```

Option 4 - Override YAML config with CLI arguments:
```bash
# Use config.yaml but enable verbose logging for this run
npm run dev -- --verbose-logging true

# Mix YAML config with specific CLI overrides
npm run dev -- --event-detection-batch-size 8 --verbose-logging true
```

**Note:** Command-line arguments always override YAML configuration values.

## Architecture

This is an event digest CLI that processes Telegram messages through a 10-step filtering pipeline to extract relevant events. The codebase follows **Clean Architecture** and **Domain-Driven Design (DDD)** principles.

### Project Structure

```
src/
├── domain/                         # Business logic & domain entities
│   ├── entities/                   # Domain entities (DigestEvent, SourceMessage, etc.)
│   │   ├── digest-event.ts         # Core DigestEvent entity with optional fields
│   │   ├── source-message.ts       # Raw message data from any source
│   │   ├── interest-match.ts       # Interest match with confidence score
│   │   ├── event-type-classification.ts  # Event type classification with confidence
│   │   ├── event-location.ts       # Venue/address + matched location, with formatLocation()
│   │   ├── digest-event-description.ts  # Structured event information
│   │   ├── attendance-mode.ts      # AttendanceMode enum (OFFLINE/ONLINE/HYBRID)
│   │   └── index.ts                # Barrel export
│   ├── interfaces/                 # Domain interfaces (DDD abstraction layer)
│   │   ├── ai-client.interface.ts  # IAIClient interface for GPT operations
│   │   ├── cache.interface.ts      # ICache interface for caching operations
│   │   ├── message-source.interface.ts  # IMessageSource interface for Telegram
│   │   ├── reported-events.interface.ts # IReportedEvents: events already delivered, per recipient
│   │   └── index.ts                # Barrel export
│   ├── services/                   # Business logic services (filtering, matching, etc.)
│   │   ├── event-cues-filter.ts    # Step 2: Text-based event filtering
│   │   ├── digest-splitter.ts      # Step 3: Split roundup posts into one message per event
│   │   ├── event-detector.ts       # Step 4: GPT event detection
│   │   ├── event-classifier.ts     # Step 5: Event type classification
│   │   ├── schedule-matcher.ts     # Step 6: Schedule extraction & matching (longest service)
│   │   ├── location-matcher.ts     # Step 7: Venue/address extraction and location filtering
│   │   ├── interest-matcher.ts     # Step 8: Interest matching with confidence (processes individually)
│   │   ├── event-deduplicator.ts   # Step 9: Collapse the same event from multiple sources (no GPT)
│   │   ├── event-describer.ts      # Step 10: Event description generation
│   │   └── index.ts                # Barrel export
│   └── constants.ts                # Domain constants (DATETIME_UNKNOWN)
├── application/                    # Use case orchestration
│   ├── event-pipeline.ts           # 10-step pipeline orchestrator
│   └── index.ts                    # Barrel export
├── data/                           # External systems (infrastructure layer)
│   ├── openai-client.ts            # OpenAI API client wrapper
│   ├── telegram-client.ts          # Telegram API client with session management
│   ├── cache.ts                    # Eight-tier caching system
│   ├── reported-events-store.ts    # Events already delivered per recipient (state, not cache)
│   └── index.ts                    # Barrel export
├── config/                         # Configuration management
│   ├── types.ts                    # Config interface definition
│   ├── defaults.ts                 # Default values & all GPT prompts
│   ├── constants.ts                # Config constants (GROUP_MESSAGE_MULTIPLIER)
│   ├── args-parser.ts              # CLI argument parsing & validation
│   ├── yaml-loader.ts              # YAML configuration file loading
│   ├── validator.ts                # Config validation & merging logic
│   └── index.ts                    # Barrel export with parseArgs function
├── shared/                         # Shared utilities & cross-cutting concerns
│   ├── date-utils.ts               # Date normalization (single source of truth)
│   ├── logger.ts                   # Logging utilities (verbose/normal)
│   ├── batch-processor.ts          # Batch processing & rate limiting
│   ├── readline-helper.ts          # Input prompts for Telegram auth
│   ├── debug-writer.ts             # Debug file writer (6 files)
│   ├── types/                      # Shared types
│   │   ├── debug-entries.ts        # Debug entry type definitions
│   │   └── index.ts                # Barrel export
│   └── index.ts                    # Barrel export
├── presentation/                   # Output formatting
│   ├── event-reporter.interface.ts # IEventReporter interface for output
│   ├── event-printer.ts            # Console event output formatting
│   ├── event-sender.ts             # Telegram message sending
│   ├── calendar-link.ts            # Google Calendar prefill URL, shared by both reporters
│   └── html-escape.ts              # Escaping for Telegram's HTML parse mode
├── cache-variant.ts                # buildCacheVariant: the GPT cache key for a config, shared by the bootstrap and the model evals
└── index.ts                        # Application bootstrap
```

### Core Pipeline Flow

The pipeline is orchestrated by `application/event-pipeline.ts` which coordinates all domain services:

1. **Message Fetching** (`data/telegram-client.ts`) - Fetches messages from Telegram groups/channels using GramJS with incremental fetching via minId parameter
2. **Event Cue Filtering** (`domain/services/event-cues-filter.ts`) - Text-based filtering using configurable date/time keywords, plus one fixed pattern for short English dates ("Sun, 13 Dec", "13 Dec", "Dec 13"). The keywords are substrings, so they cannot carry the short names: a cue of `dec` or `sun` would also pass "decide" or "sunset". The pattern counts a short month only as a whole word next to a day number. Short weekdays are not matched on their own, because next to a number they read opening hours ("Mon 10:00-22:00") as a date; on the cache below, the two posts a weekday branch would have added both matched only by reading an hour as a day number. It exists because `@itafishatbs` writes every post this way, and on the 2026-12-02 message cache 49 of its 57 posts were being dropped here. The same pattern also admits `georgiaafisha`'s weekly roundups ("WEEK EVENTS | 9 NOV - 15 NOV"), which step 3 then splits. A second fixed pattern admits dates written as numbers ("17.11", "23.12 16:00", "08.03.2026"); on the 2026-12-10 message cache that is how 67 of `tbilisi_afisha`'s 70 posts and 48 of `sandbox_events`' 55 write their date. It reads the second number as a month only when it is two digits from 01 to 12, so a clock time written with a dot ("19.30", "18.00") and a decimal ("2.5") are not dates; a number with a currency on either side ("4.12 GEL", "$3.10"), one followed by `%`, and one running on into further digits ("1.12.3") are refused too. Any other number whose fraction is 01–12 still reads as a date — a clock time ("19.05"), which no text test can tell apart, and a two-part version ("Python 3.12")
3. **Digest Splitting** (`domain/services/digest-splitter.ts`) - Turns a roundup post listing several events into one message per event, so detection is not handed a message holding six announcements and made to discard all of them. The afisha channels publish a whole day or weekend as one post ("планы на четверг", "WEEKEND EVENTS"), and `eventDetectionPrompt` excludes digests by design, because one message means one event to every step after it — one datetime, one venue, one cache entry. Splitting here keeps that assumption intact rather than relaxing detection: what leaves this step is still one event per message. A fragment inherits its parent's timestamp and `source`, carries the parent's whole text as `roundup` (step 7 reads a city off its headings), and takes the link `<parent>#<n>` — unique, so the later caches key it apart, and still a working link, since Telegram ignores the URL fragment and opens the post. The suffix is an internal id, so nothing reader-facing shows it: both reporters and the calendar link render links through `postLink()`, which strips it. A message is offered to the model only if some one signal reaches `MIN_DIGEST_SIGNALS` (3): distinct clock times, distinct day-plus-month dates, or repeated `📍`/`🎟` markers. Any *one* of them suffices, because a programme repeats some field per entry but which one varies — a day's agenda repeats times, a month's roundup repeats dates, a venue list repeats pins; requiring several at once rejects each in turn. A programme of exactly two events can show at most two of any of those, so it is admitted by a second rule instead: `MIN_LEADING_ENTRIES` distinct values of one kind — time, date or weekday — each *opening* a line, after any bullet or emoji and an optional `Дата:`/`Date:` label ("🎙 21:00 — стендап", "📝 23:00 — Сетлист"). Values are compared by what they stand for, so one date written in Russian, in English and as `25.12` counts once, while a dotted pair readable both as a date and as a time (`19.10`) is not counted at all. The kinds are counted apart so that the commonest single announcement, its date on one line and its time on the next, does not pass. A single event that lists its own schedule a line per step, or a trip's day-by-day itinerary, is laid out exactly like a two-event programme and reaches the model, costing one call. The gate was first written on clock times alone. Tuned against the 966 messages a *previous* run had discarded at detection, that version selected 118 of them and missed two real digests in the very channel that prompted the step, one of them a Boiler Room listing — so the blind spot cost exactly the music the step exists to recover. Counting dates and markers too took it to 196 of those 966 and caught both. (Beware the baseline when comparing against the diagram below, which counts the full cue-filtered input of a later and larger run, not that run's detection discards.) Measured in anger on 2026-10-01: 366 candidates out of 2,536 cue-filtered messages, of which 134 were real digests — so roughly a third of what the gate admits is a digest, and the rest cost one call each to rule out. What still slips through is a roundup that enumerates events in prose, naming neither times nor dates nor venues per entry nor opening its entries' lines with one; those stay discarded at detection. A reply of one fragment is treated as "not a digest": restating a single announcement as a paraphrase of itself gains nothing. A **truncated** reply is discarded wholesale — the whole batch is skipped for the run and nothing is cached. Partially using one is the trap: the message the cut landed in keeps only the events emitted before it, and the messages numbered *after* it were never answered at all, which the per-message read below takes as "not a digest". Caching either makes it permanent, since the key is link + model + effort + prompt and none of those change on a rerun, so nothing would re-ask. Skipping costs one run's split and leaves the next free to retry. Controlled by `splitEventDigests` (default: true). The branching is drawn under *Step 3's two forks* below
4. **GPT Event Detection** (`domain/services/event-detector.ts`) - AI-powered filtering to identify single event announcements, returns DigestEvent[] with message field and event_detection_confidence (0.0-1.0 score)
5. **Event Type Classification** (`domain/services/event-classifier.ts`) - GPT classifies event type (offline/online/hybrid) and applies filtering based on skipOnlineEvents, adds event_type_classification field (EventTypeClassification with type and confidence) to DigestEvent. Online needs the post to *state* an online format; a post naming no place and no format is offline. The prompt once listed "no physical location mentioned" as a sign of online, so every venue-less line step 3 split out of a roundup was dropped: on the 2026-12-14 cache, 8 of the 9 lines of one week's IT roundup came back online, among them two events whose own posts name a venue and were classified offline at 0.99. `npm run eval:classification` (2026-12-14, gpt-6-luna, effort low and medium) scores the old prompt at 3 of 12 non-online cases kept and the new one at 12 of 12, with both online cases skipped under each
6. **Schedule Filtering** (`domain/services/schedule-matcher.ts`) - Extracts datetime with GPT, filters by user availability slots, adds start_datetime field to DigestEvent. The prompt treats a date that only says when something ends as no start at all: an exhibition already running and announced as "until 15 January" answers `unknown`, and opening hours beside the closing date are not a start time. Such a post is then discarded as "no date/time found", like any post naming no date — a running exhibition is not listed on any day. Without that rule the model returned the closing date as the start, so the digest reported the exhibition on its last day; measured on 2026-12-14 over the 119 schedule fixtures held that day (gpt-6-luna, effort low), the rule took undated-reported-as-undated from 7 of 10 to 10 of 10 and exact start from 115 to 118 of 119, with date-only-marked-as-having-no-time unchanged at 38 of 39
7. **Location Filtering** (`domain/services/location-matcher.ts`) - Extracts the venue and address with GPT and, when `locationFilter` is set, decides which configured location the event falls in. The match has to be a model judgement: a post reading "Fabrika, Egnate Ninoshvili St 8" never names Tbilisi, so a string comparison would drop it. Runs after schedule filtering so only date-surviving events are paid for, and before interest matching and description so out-of-city events never reach the two costliest steps. Adds `event_location` to DigestEvent. The prompt also receives the message's `source` on a `[posted in: ...]` line as a **last-resort** hint, since a channel title often names a city ("АФИША ТБИЛИСИ ДОСУГ") while the post it carries does not. It is explicitly weak evidence: capped at 0.75 confidence, used only when the message gives no city, address or recognisable venue, and never allowed to override the post — a Batumi venue announced in a Tbilisi channel is in Batumi, and the aggregator channels routinely cover a whole country rather than one city. This exists because a venue the model cannot place is otherwise discarded as "outside configured locations" while an event naming *no* place at all survives under `includeEventsWithoutLocation`, which had it dropping real events (Tatuza Jazz Club, Woody Bar, Letters & Numbers) on strictly more information than it keeps others on. The same asymmetry cuts the other way for a place outside the list: a reply with both VENUE and ADDRESS `unknown` and no match is stored as "names no place" (`null`), which `includeEventsWithoutLocation` keeps, so a post naming only a city — "в Батуми", a concert in Istanbul, a trip to Oman — had no field to carry it in and stayed in a Tbilisi digest. The prompt therefore widens ADDRESS to the city, region or country when the post gives nothing finer, states that both fields `unknown` means no place at all, and counts only a place the event happens in, not one the post merely mentions (a lecture's subject, a band's home city, a trip's departure point). A second way to the same wrong answer is a reply line the step cannot use — one the model left out, one naming a location number the list does not hold, or a reply that came back empty. Such an event used to be read as "names no place" on the spot; it is now asked once more, in a batch of the unanswered events alone, and only a second miss is read that way — and cached that way where the second reply had content, so a stored `null` stands for "asked twice, never answered" as well as for the model's own "no place", and the location eval scores either as a no-place answer. The debug entry of a twice-asked event carries the first reply as `first_ai_response`. The prompt's examples assume a one-entry list and it says to use only a number from the list shown. `evals/location-reask.test.ts` pins the re-ask with scripted replies, since the model loses lines only now and then: before the re-ask existed, one eval run in six lost six Batumi posts at the tail of one batch, and seven reruns of that batch never reproduced it, so which form the lost lines took was not established. Measured on 2026-12-14 over the 121 location fixtures held that day (gpt-6-luna, effort low, Tbilisi the only configured location): outside events scored right went from 44 to 53 of 59 and none is answered "no place"; inside went from 50 to 52 of 52, posts naming no place stayed at 9 of 10, and venue went from 110 to 112 of 121. That run made one re-ask (9 calls for 8 batches). Each figure moves by one or two between runs of one prompt. The six outside misses that remained in that run were Batumi venues the model placed in Tbilisi ("Woody", "Shelter Bar", "Titsiani") — bars a post names with no city, which nothing but the channel can place. The hint above was not reaching the model for them: a channel configured by handle is read back from the entity file as an id and an access hash, so on every run after the first the line read `[posted in: @events_ge]` where the channel's title begins "Батуми АФИША", and the run of 2026-12-11 kept 18 of that channel's events as Tbilisi. The title is now kept in the entity file and taken from the posts each fetch returns (see `SourceMessage` and `entity-cache.ts` below). The fixtures had no `source` either, so the eval was measuring the step without its hint; with the title added to that one channel's 26 fixtures and the prompt unchanged, outside went from 53 to 57 of 59 in both of two runs (2026-12-14, 2 calls each), with inside at 52 of 52, posts naming no place at 9 of 10, and venue at 114 and then 112 of 121. The two outside misses left ("G17", "360 Sky Bar") turned out not to be a title's to settle: both are step 3 fragments of roundups that state Batumi once, in a heading — one headed as New Year venues in Batumi, the other listing Batumi concerts and then a separately headed Tbilisi block — and the fragment keeps the entry's date, name and venue but not the heading. So a fragment now carries its parent's text as `roundup`, and the prompt prints it: the post goes in full, line breaks kept, between `=== ROUNDUP ===` and `=== END OF ROUNDUP ===` before the messages, and each of its events is followed by a `[from the roundup above]` line. The prompt's FROM A ROUNDUP rule has the model read the heading *nearest above* the entry (a roundup can cover two cities; its title is that heading only when no other stands between), tells it the roundup's own numbering is not message numbering, lets the heading outrank what a venue's name suggests — hotel and club names repeat across cities, and "360 Sky Bar (Sheraton)" had been placed in Tbilisi on its name — and lets only a city or address written in the entry itself outrank the heading. **A prompt holds the events of one roundup at most** (`batchByRoundup`): whole posts are batched as before, and each roundup's events are asked about on their own. That is a measured necessity and not tidiness. With several roundups printed in one prompt the model read entries against the wrong one: over seven runs on 2026-12-14, two events of a bar's weekly schedule, which names no city, came back as "Батуми" in two runs — a city only another roundup of the same prompt named — two Batumi events came back as Tbilisi in one, and rewording the rule moved which of these happened without ending them. With one roundup to a prompt, three runs from scratch each placed all 121 fixtures. The price is calls: one batch per roundup with an event left to ask about, 28 calls for the 121 fixtures where mixed batches took 8 to 12. The step hands its events on in the order it received them, so the grouping does not show downstream. The fix is in step 7 rather than in step 3's prompt for two reasons: a new splitting prompt re-asks every candidate of the costliest step, and it re-splits posts whose fragments keep their links, so steps 4 to 10 would go on serving answers cached for the old fragment text. The roundup is in step 7's cache key beside the source, since the model is shown it. A fragment's link fixes its parent and a post's text does not change, so the hash never moves once written; what it separates is an answer given before the roundup was shown from one given with it, which under a custom `locationExtractionPrompt` nothing else would. The cost on the first run is one re-ask of every step 7 entry under the default prompt, the prompt having changed (the same re-ask the source's entering the key already causes, if no run came between), and of every fragment's entry under a custom one. With `writeDebugFiles` on, each debug entry of a roundup's batch records the whole prompt, roundup included. Both insertions into the prompt go through a function, so `$&` or `$'` in a post is text and not a replacement pattern. Figures, with the roundup added to the 52 fragment fixtures (2026-12-14, gpt-6-luna, effort low, Tbilisi the only configured location): outside went from 57 of 59 to 59 of 59. Two fixtures then read as misses whose labels the roundup contradicts — "Medea (Radisson)" labelled Tbilisi inside the Batumi New Year roundup, and a rugby match labelled as naming no place inside a roundup headed as a weekend in Tbilisi — and were relabelled, which makes the set 52 inside, 60 outside and 9 naming no place. At one roundup per prompt, three runs from scratch: 52 of 52, 60 of 60 and 9 of 9 in each, venue 116, 114 and 112 of 121 (29, 28 and 28 calls). The wording around the rule matters as much as the rule: a sentence elsewhere in the prompt that sent a roundup event with an unrecognised venue to this rule alone cost two events of a Batumi channel their channel-title hint in one run of three, since their roundup names no city; it now sends such an event on to LAST RESORT. `evals/roundup-city.test.ts` pins, at no cost, that a fragment still carries its roundup after steps 4 to 6, that step 7 prints each roundup once, whole, before its own events and no others, that a batch with no fragment is asked exactly as before, and that an answer given without the roundup is not served once it is shown. **On a real run** (2026-12-14, the first since the channel's title reached the `[posted in: ...]` line on every run and the roundup entered the prompt; 3,801 messages in the window, printed to the console, nothing delivered) 195 events reached the step, 111 of them fragments, asked in 23 batches and one re-ask — 24 calls. It kept 103 and discarded 92 as outside the configured locations, where the run of 2026-12-11 discarded 41 of 252 (that run's step 7 debug file). Read one by one against their posts: none of the 102 kept with a place is in another city; the one left, a pub crawl (`georgiaafisha/6571#2`) from a weekly roundup that states no city for it and whose other entries are in Batumi, was kept as naming no place, and which city it is in was not established. Of the 92 discarded, one is in Tbilisi — a one-line invitation in a Tbilisi chat that names no place (`mytbilisi_chat/884120`), answered with ADDRESS "Тбилиси" and INDEX -1, the model taking the chat's title for the address and not for the index. A second is a matter of where the line is drawn: a New Year stay at a farm in Kiketi (`ProGeorgian/36089`), a village some 25 km from the centre that is understood to lie within Tbilisi's municipal boundary (not checked against a source), was discarded and is counted here as outside, the wanted location being read as the city. The re-ask was for three lines whose INDEX came back as "−1" written with U+2212, which `parseInt` does not read as a number; the second answer used the ASCII sign. The recall eval at the same commit (2026-12-14): 0.833 (20 of 24) where it was 0.792 (19 of 24) on 2026-12-11, when the eval landed, no wanted event lost at step 7 where one was, and 141 of 189 events kept by the step where 158 of 192 were
8. **Interest Matching** (`domain/services/interest-matcher.ts`) - Matches events to user interests with confidence scoring and validation, adds interest_matches field to DigestEvent
9. **Deduplication** (`domain/services/event-deduplicator.ts`) - Collapses the same event announced by several sources into one entry. Makes no GPT calls, so it is neither cached nor rate-limited. Runs before description so duplicates never reach the costliest GPT step; the trade-off is that no normalised title exists yet, so events within a calendar day are compared by token overlap on source-message content alone. Posts of at least 20 distinct tokens are compared by containment (share of the *shorter* post's tokens found in the longer one, threshold 0.8) so that a trimmed or reworded repeat announcement still collapses; shorter posts fall back to Jaccard at the same threshold, where a length difference is evidence rather than noise. Text alone stopped being sufficient once step 3 began emitting fragments: two aggregators each rewrite one listing in a single line, independently and often in different languages, so the texts are short and barely overlap. Measured on the 2026-10-01 run, a Russian fragment and the English original of one club night shared 0.40 of their tokens and another real pair only 0.22 — while unrelated same-day events also sit near 0.2, so no threshold on text separates them. Three further signals were added, each validated against eight hand-checked duplicate clusters in that run's 63 events: **near-identical text** (containment >= 0.9 at any length, since the length-aware rules assume a verbatim cross-post and a rewritten one-liner is not that); **same venue with compatible times**, where compatible means equal or unknown on one side — a cinema or bar legitimately runs two events in a day, and two *stated* times that disagree are what distinguishes them, while an unstated time is a placeholder and not evidence; and **same stated minute plus text overlap**, where the overlap is doing real work: start times cluster so hard that the minute alone would have merged 15 unrelated pairs. On that run, with the overlap then measured on whole content, these took 48 events to 41 with zero false merges, collapsing one concert announced six times into a single entry. A wider labelled set showed whole content does not hold for every source: every line of an aggregator's roundup repeats the date and price in one template, so two lines naming different events ("MGZAVREBI. ACADEMY. 70 GEL" and "SHANNON GIBBONS QUARTET" on the same evening) cleared the bar. The same-minute overlap is therefore measured on *identity* tokens — the content without month and weekday names in full and short form, currency words, layout labels ("Event Description") and any token carrying a digit — and needs at least two of them shared, since a one-line fragment's identity can be little more than the city it names. How the rule set scores now is the dedup eval's to state. Two fragments split out of one post are never merged, pairwise or through a third posting: they share the parent's `originId` with different text, and step 3 split them precisely because they are different events. The same post reaching step 9 twice carries one `originId` with the same text, and does merge. A venue of nothing but short generic words ("bar", "club") is refused as an identity. A post joins a cluster if it matches *any* member, not just the survivor. Keeps the earliest posting and records the rest — including sources those postings had themselves absorbed — in `duplicate_sources`. The printer spells them out on the event's `🔗` line; the sender links only the survivor, from the event title, and shows the rest not at all — they are copies of what the title already opens. When the earliest posting gave a date but no time and a later copy states one, the survivor adopts that time rather than reporting `(time unspecified)` for an hour the cluster knows. Controlled by `deduplicateEvents` (default: true)
10. **Event Description** (`domain/services/event-describer.ts`) - Generates structured event descriptions with GPT, adds event_description field (DigestEventDescription type) to DigestEvent

#### Step 3's two forks

Splitting is the one step whose output can be *larger* than its input, so it is
the one place where message counts have to be reconciled rather than just
filtered. There are two forks, and the distinction between them is the cost
control: the first is a free text test that keeps the expensive branch narrow,
and only the second is the model actually judging whether a post is a digest.

Counts are from the run of 2026-10-01, as an illustration of the proportions —
they are not invariants.

```
                        After cue filter
                             2,536
                               │
                 ┌─────────────┴─────────────┐
       FORK 1 (free, text) ── looksLikeDigest()
                 │                           │
            no signals                  >=3 of a signal
            "bypass"                     "candidate"
              2,170                          366
                 │                           │
                 │                 ╔═════════╧═════════╗
                 │                 ║  STEP 3  (1 GPT   ║
                 │                 ║  call per 3 msgs) ║
                 │                 ╚═════════╤═════════╝
                 │                           │
                 │              FORK 2 (model's verdict)
                 │            ┌──────────────┼──────────────┐
                 │       "N|single"     "N|event"xk     cut off
                 │           232         134 digests        0
                 │            │              │              │
                 │            │         expand 1->k         │
                 │            │          1,032              │
                 │            │              │          skip, don't
                 │            │              │         cache, retry
                 │            │              │         next run
                 │            │              │              │
                 └────────────┴───────┬──────┴──────────────┘
                                      │
                           CONVERGE (original order)
                        2,170 + 232 + 1,032 + 0 = 3,434
                                      │
                                      v
                            Step 4 - Detection
                                   3,434
```

Three things the shape is load-bearing for:

- **The bypass branch is most of the traffic and costs nothing.** 366 of 2,536
  messages reached the model. That is why fork 1 is a dumb text test and not an
  AI call — the gate exists to keep the per-message-expensive step narrow.
- **The two pass-through branches are not the same thing**, though both emit the
  message unchanged. `N|single` means the model looked and declined, and is
  cached as `[]` so it is never re-asked. *Cut off* means it was never judged, and
  is deliberately not cached so the next run retries. Collapsing the two would
  record a truncated batch as "the model said single" and lose those digests
  permanently.
- **Convergence preserves input order.** The output is rebuilt by walking the
  original message list and substituting fragments in place, not by appending
  them at the end. Step 9 compares events within a calendar day, so the ordering
  it sees should not depend on which posts happened to be digests.


### Key Components

**Domain Entities** (`domain/entities/`):
- `SourceMessage`: Raw message data from any source (timestamp, content, link, `originId`) plus an optional `source` — the channel/group title, stamped on at fetch time and used by step 7 as a last-resort city hint. Exports `postLink()`, the single source of truth for rendering a message's link: it drops the trailing `#<n>` a step 3 fragment carries, which is a cache-key device and not something a reader should see. Deliberately **not** cached: it is attached on the way out of `fetchMessagesFromSource`, after the cache write, so messages cached before the field existed still carry it and a renamed channel takes effect on the next run that fetches a post from it. For a source configured by handle the value is the channel's **title**, not the handle: it is taken from the channel object Telegram returns with each fetched post, kept in the entity file for the runs that fetch nothing new, and asked for by id when a channel has neither. That read happens once if it yields a title; one that fails, or finds none, stores nothing, leaves the config entry standing in for that run, and is made again on the next run with no new post. Messages served from the cache after a failed fetch carry it too. `originId` is the source's own id for the post (Telegram sets the permanent `https://t.me/c/<chatId>/<postId>` URL, built on the chat's numeric id so neither a config respelling nor a channel's username change moves it), opaque to everything downstream and the identity the delivered-events record keys on. Unlike `link` it is never rewritten: a step 3 fragment takes a suffixed `link` to key the caches apart but inherits its parent's `originId`, so identity never depends on how the model split a post. Every source must make it stable and unique across all sources. A step 3 fragment also carries `roundup`, the full text of the post it was split from, which step 7 reads for a city stated in a heading; it is set as the fragments are built and kept in no cache, the parent being in the message cache already (step 7's debug file records it, inside the prompt)
- `InterestMatch`: Interest matching result with confidence score (0.0-1.0)
- `EventTypeClassification`: Event type classification result with type (AttendanceMode) and confidence (0.0-1.0)
- `EventLocation`: Where an event is (venue, address), the configured location it matched, and a 0.0-1.0 confidence in that match. The address is the street or district, or the city, region or country as the post wrote it when it gives nothing finer. Exports `formatLocation()`, the single source of truth both reporters use to render the `📍` line; a post naming only its city therefore shows the city in the post's own spelling ("Тбилиси"), and the configured location's name appears only when the post named no place and the source's title placed it
- `DigestEventDescription`: Structured event information (title, short_summary)
- `DigestEvent`: Single event type with optional fields populated through pipeline stages:
  - Step 4 adds: `message: SourceMessage` and `event_detection_confidence?: number` (0.0-1.0 confidence score)
  - Step 5 adds: `event_type_classification?: EventTypeClassification` (contains type: AttendanceMode enum and confidence: number)
  - Step 6 adds: `start_datetime?: Date`
  - Step 7 adds: `event_location?: EventLocation` (venue/address plus the matched configured location)
  - Step 8 adds: `interest_matches?: InterestMatch[]` (with confidence scores)
  - Step 9 adds: `duplicate_sources?: SourceMessage[]` (other postings of the same event)
  - Step 10 adds: `event_description?: DigestEventDescription`
- `AttendanceMode`: Enum defining how attendees can participate (OFFLINE = 'offline', ONLINE = 'online', HYBRID = 'hybrid')

**Domain Services** (`domain/services/`):
- `event-cues-filter.ts`: Text-based event filtering using keyword matching (Russian/English date keywords)
- `digest-splitter.ts`: Roundup splitting (step 3) — one message per event, uses aiClient.call()
- `event-detector.ts`: GPT-powered event announcement detection with confidence scoring, uses aiClient.call()
- `event-classifier.ts`: Event type classification (offline/online/hybrid) with confidence-based filtering, uses aiClient.call()
- `schedule-matcher.ts`: Schedule extraction and availability matching (longest service), uses aiClient.call()
- `location-matcher.ts`: Venue/address extraction and location filtering (step 7), uses aiClient.call()
- `interest-matcher.ts`: Interest matching with confidence scoring and validation (processes individually for accuracy), uses aiClient.call()
- `event-deduplicator.ts`: Duplicate collapsing (step 9) — pure text comparison, no aiClient
- `event-describer.ts`: Event description generation, uses aiClient.call()

The seven GPT services resolve their reasoning effort via `getStepReasoningEffort(config, step)` (`config/validator.ts`) and pass it as `aiClient.call(prompt, { reasoningEffort })`.

**Application Layer** (`application/`):
- `event-pipeline.ts`: Orchestrates entire 10-step pipeline with dependency injection (IAIClient, ICache, IMessageSource, DebugWriter), coordinates all domain services, manages debug file writing, provides step-by-step progress logging (e.g., "Step 4/10: Detecting event announcements...")

**Data Layer** (`data/`):
- `openai-client.ts`: OpenAI API wrapper implementing IAIClient interface, rate limiting (1-second delays), uses the **gpt-6-luna** model (exported as `GPT_MODEL` so cache keys can be scoped to it). Passes no `temperature` — gpt-6-luna is a reasoning model and rejects it. `reasoning_effort` comes from the caller, defaulting to `'low'`. Includes retry logic with exponential backoff for rate limit errors (max 3 retries: 2s, 4s, 8s delays). Also checks `finish_reason`: `'length'` means the model was cut off mid-answer rather than having finished, and the returned text is a *prefix*. This is the only place that distinction still exists — a truncated reply is well-formed as far as it goes, so no parser downstream can detect it. The client logs it and calls the optional `onTruncated` callback on `AICallOptions`. A callback rather than a throw (one over-long batch would abort the whole run) or a wider return type (six other call sites churned for a condition only some can act on); a step that caches results needs to know, a step that cannot do better can ignore it and still get the warning
- `telegram-client.ts`: Telegram API client implementing IMessageSource interface (fetchMessages, sendMessage and recipientId methods; sets each message's `originId` to the post's numeric-id `t.me/c/` URL, derived on the way out so messages cached before the field existed get one too, and treats a username as one recipient regardless of case or leading `@`), session management, uses readline-helper for authentication prompts. Connects with `useWSS: true`, which puts GramJS on port 443 instead of its default raw MTProto on port 80, and this must not be dropped as noise: a consumer VPN (Hotspot Shield) intercepts port 80 and resets anything that is not HTTP. The tell is the connection closing 0–3 ms after GramJS logs it complete — faster than Telegram could answer — followed by `Error: Not connected` and an endless reconnect loop, with step 1 never starting
- `cache.ts`: Eight-tier caching system implementing ICache interface, messages and GPT results with preference-aware keys. Takes a `CacheVariant` (model + per-step reasoning effort and prompt) at construction and folds it into every GPT cache key, so changing the model, a step's effort or its prompt re-runs that step instead of serving stale results
- `reported-events-store.ts`: Implements `IReportedEvents` over `.cache/reported_events.json` — which origin ids have been delivered to which recipient id. Source-agnostic: both arrive as opaque ids and are stored as given. Throws on a failed save rather than logging it, so a lost write cannot pass for a recorded delivery
- `entity-cache.ts`: Resolved Telegram channel entities (`.cache/resolved_entities.json`), kept separate from the eight GPT/message stores. Exists to avoid repeated ResolveUsername calls and the flood-wait bans they trigger — **do not delete this file when clearing caches**. Each entry holds the channel's id, access hash and `title`. The title is there because a channel rebuilt from this file is a bare peer with no name, and the name is what step 7 is shown; without it the hint degraded to the handle on every run but the first. An entry written before the title was kept gains one from the next fetched post, or from a read of the channel by id (`channels.GetChannels`, not a username resolve) when no post is new, repeated on later runs only while it yields no title. The file's name and its lowercase keying are exported (`ENTITY_FILE`, `entityKey`) for the fixture seeders, which read titles from it. `evals/source-title.test.ts` pins this against a scripted Telegram

**Configuration** (`config/`):
- Supports YAML configuration files (config.yaml/config.yml) or command-line arguments
- Command-line arguments override YAML configuration values
- `types.ts`: Complete Config interface definition
- `defaults.ts`: All default values including event cues and all 7 GPT prompts (single source of truth)
- `args-parser.ts`: Command-line argument parsing with VALID_OPTIONS validation
- `yaml-loader.ts`: YAML file loading with error handling
- `validator.ts`: Merges user config with defaults, validates required fields
- Detailed validation for groups, channels, interests, timeslots, and message limits
- `skipOnlineEvents` parameter (default: true) excludes online-only events
- `includeEventsWithoutTime` parameter (default: true) keeps events whose date is known but whose time is not. The step 6 prompt explicitly asks for `"27 Sep 2026 unknown"` when a post names the day but not the hour; without that instruction the model answered a bare `"unknown"` and the event was dropped. Measured on 48 messages step 6 had discarded as "no date/time found", the instruction recovers a date for 47 of them, and on 48 messages that already yielded a full datetime it costs the time on 1 (a course listing several weekly slots). Such events cannot be checked against `weeklyTimeslots`, so they bypass that filter and are rendered as `"27 Sep 2026 (time unspecified)"`. A custom `scheduleExtractionPrompt` that omits the instruction leaves this option with nothing to keep. The option is **not** part of the step 6 cache key: the store holds `{ datetime, timeKnown }` as parsed from the model's answer and the option is applied on read, so toggling it costs no GPT calls
- `deduplicateEvents` parameter (default: true) collapses duplicate events (step 9)
- `splitEventDigests` parameter (default: true) splits roundup posts into one message per event (step 3). Off means digests are discarded at detection as before, and the afisha channels' day programmes — where concert listings live — go with them
- `maxInputMessages`/`--max-messages` is a legacy single limit kept for backward compatibility. It is consulted only when *neither* `maxGroupMessages` nor `maxChannelMessages` is given, and is the reason the group default reads as 800 in that case — `validator.ts` multiplies it by `GROUP_MESSAGE_MULTIPLIER`
- `locationFilter` parameter (default: `[]`) limits the digest to events in the listed places, e.g. `["Tbilisi"]`. Empty means no filtering — step 7 still runs, so venue and address are extracted for display either way. The list is an *input to the prompt* (the model returns an index into it), so it is folded into the `event_locations` cache key the same way `userInterests` is folded into `matching_interests`
- `includeEventsWithoutLocation` parameter (default: true) keeps events whose announcement named no place at all. Turning it off also drops every online event, since a virtual event has no venue to match. Applied on *read*, so toggling it re-judges cached results with no GPT calls
- `writeDebugFiles` parameter (default: false) enables debug file output to debug/ directory
- `verboseLogging` parameter (default: false) enables detailed processing logs with cache stats, batch numbers, and DISCARDED message links
- **Configurable confidence thresholds** (all optional with defaults optimized for quality filtering):
  - `minEventDetectionConfidence` (default: 0.7): Minimum confidence (0.0-1.0) for step 4 event detection; higher values = fewer but more certain events
  - `minEventClassificationConfidence` (default: 0.7): Minimum confidence (0.0-1.0) for step 5 event type classification; higher values = stricter classification. Applied on read, so retuning it costs no GPT calls
  - `minLocationConfidence` (default: 0.7): Minimum confidence (0.0-1.0) for step 7 location matching; applied on read, so retuning it costs no GPT calls
  - `minInterestConfidence` (default: 0.75): Minimum confidence (0.0-1.0) for step 8 interest matching; GPT assigns scores, only matches ≥ threshold are included. Applied on read, so retuning it costs no GPT calls
- **Configurable GPT batch sizes** (all optional with defaults optimized for balance of speed and accuracy):
  - `digestSplittingBatchSize` (default: 3): Controls batch size for step 3 digest splitting. Small for the same reason as step 10's: a digest post is long and its answer longer still, since every event in it comes back in full
  - `eventDetectionBatchSize` (default: 16): Controls batch size for step 4 event detection
  - `eventClassificationBatchSize` (default: 16): Controls batch size for step 5 event type classification
  - `scheduleExtractionBatchSize` (default: 16): Controls batch size for step 6 schedule extraction
  - `locationExtractionBatchSize` (default: 16): Controls batch size for step 7 location extraction
  - `eventDescriptionBatchSize` (default: 3): Controls batch size for step 10 event description generation
- **Configurable reasoning effort** (trades accuracy against cost and latency):
  - `reasoningEffort` (default: `low`): Effort for every GPT step; one of `none`, `low`, `medium`, `high`, `xhigh` (values defined by `REASONING_EFFORTS` in `domain/interfaces/ai-client.interface.ts`; `max` is excluded because openai@6's type union omits it)
  - Per-step overrides, each falling back to `reasoningEffort`: `digestSplittingReasoningEffort`, `eventDetectionReasoningEffort`, `eventClassificationReasoningEffort`, `scheduleExtractionReasoningEffort`, `locationExtractionReasoningEffort`, `interestMatchingReasoningEffort`, `eventDescriptionReasoningEffort`
  - Resolved through `getStepReasoningEffort(config, step)` in `config/validator.ts` — the single source of truth used by both the AI calls and the cache keys
  - Reasoning tokens share the completion-token budget, so raising effort on step 10 (one output block per input message) risks truncating the response
- **Configurable GPT prompts** (all optional with sensible defaults in config/defaults.ts):
  - `digestSplittingPrompt`: Customizes digest detection and splitting (step 3) - uses `{{MESSAGES}}` placeholder, where each message is preceded by its posting date. Answers `NUMBER|single` for a message holding at most one event, or a run of `NUMBER|event` marker lines each followed by that event's text. A message the reply never mentions is read as `single`. The prompt insists every block restate its own date, because entries in a roundup give only a time while the date is written once in the heading — without carrying it down, step 6 reads the fragment against the wrong day
  - `eventDetectionPrompt`: Customizes event detection logic (step 4) - uses `{{MESSAGES}}` placeholder
  - `eventTypeClassificationPrompt`: Customizes event type classification (step 5) - uses `{{MESSAGES}}` placeholder
  - `scheduleExtractionPrompt`: Customizes datetime extraction (step 6) - uses `{{TODAY_DATE}}` and `{{MESSAGES}}` placeholders
  - `locationExtractionPrompt`: Customizes venue extraction and location matching (step 7) - uses `{{LOCATIONS}}` and `{{MESSAGES}}` placeholders. Responses are pipe-separated (`NUMBER|VENUE|ADDRESS|INDEX|CONFIDENCE`) rather than colon-separated, because venue names and addresses contain colons. The `[posted in: ...]` and `[from the roundup above]` lines and the roundup post itself arrive inside `{{MESSAGES}}`, so a custom prompt receives them without a placeholder of its own — but has to say what they are for, as the default does, or the model is left to guess
  - `interestMatchingPrompt`: Customizes interest matching logic (step 8) - uses `{{EVENTS}}` and `{{INTERESTS}}` placeholders
  - `eventDescriptionPrompt`: Customizes event description generation (step 10) - uses `{{EVENTS}}` placeholder
  - See config.example.yaml for placeholder documentation and example prompts
- **Event Delivery** (optional):
  - `sendEventsRecipient` (no default): Telegram recipient for event delivery (e.g., @username or chat ID); when configured, events are sent to this recipient instead of being printed to console. Events already delivered to this recipient on an earlier run are not sent again (see `.cache/reported_events.json`); another recipient still receives them. When undefined (default), events are printed to console.
  - `sendEventsBatchSize` (default: 5): Number of events to send per Telegram message batch. Consecutive batches are spaced by `RATE_LIMIT_DELAY`, since a burst of messages is what Telegram rate-limits on

**Shared Layer** (`shared/`):
- `date-utils.ts`: Single source of truth for date normalization, handles GPT's inconsistent formats, exports DATE_FORMAT and MAX_FUTURE_YEARS constants
- `logger.ts`: Logging utilities with verbose mode support (fixed parameter name from `verbose` to `isVerbose`), uses "✗ Discarded:" prefix for filtered messages in verbose mode
- `batch-processor.ts`: Generic batch processing utilities, exports RATE_LIMIT_DELAY constant
- `readline-helper.ts`: Extracts duplicated readline logic from telegram-client, handles password/code prompts (fixed type issues with MutableReadline interface)
- `debug-writer.ts`: Concrete implementation for debug file writing, writes 7 debug files (digest_splitting.json, event_detection.json, event_classification.json, schedule_filtering.json, location_filtering.json, interest_matching.json, event_description.json). Like Logger, this is a concrete class used directly (not abstracted behind an interface)
- `types/debug-entries.ts`: Debug entry type definitions using primitive types (DebugEventDetectionEntry, DebugTypeClassificationEntry, DebugScheduleFilteringEntry, DebugLocationFilteringEntry, DebugInterestMatchingEntry, DebugEventDescriptionEntry) - uses primitives instead of domain entities to maintain clean architecture boundaries

**Presentation Layer** (`presentation/`):
- `event-reporter.interface.ts`: IEventReporter interface defining report() method for event output
- `event-printer.ts`: Console output formatting with emoji icons, sorts events by datetime, implements IEventReporter
- `event-sender.ts`: Telegram message sending with batch support, formats events as structured Telegram messages, implements IEventReporter. Consecutive batches are spaced by `RATE_LIMIT_DELAY`. **Never sends an event twice to the same recipient**: an event is identified by the `originId` of its announcement and of every `duplicate_sources` posting step 9 folded into it, and is skipped when any of them is in `IReportedEvents` for the recipient — keyed by `IMessageSource.recipientId`, so which spellings name one recipient is the source's rule, not the sender's. No content is compared, so a post the record has not seen is a new event. Events split out of one roundup share its `originId`, so once they are delivered the roundup counts as delivered and a later re-split cannot bring any of them back. Since sorting scatters them across batches, an origin is recorded only after *all* of its events in the run have gone out. A skipped event's ids are recorded again, so a new posting that arrived folded into an already-sent event is remembered once the original leaves the message window. Nothing is recorded before its batch is sent, so a failure part-way leaves exactly the undelivered events for the next run. The console printer records nothing: only a delivery to a recipient counts as reported. Sends **HTML**, so both URLs hide behind tappable text — the event title opens the announcement and an `Add to calendar` label carries the calendar URL — which means every interpolated field has to go through `escapeHtml`. There is no `🔗` line (the title replaced it), but the `🏷️` line is present, between `📍` and `📝` exactly as the printer orders it, so both reporters render an event the same way. It was omitted once on the reasoning that the matched interests are the reader's own `userInterests` read back to them; in practice they are what tells you *why* an event surfaced, which is worth a line in the digest you actually read. Interests are free text, so they go through `escapeHtml` like every other field
- `calendar-link.ts` builds its query with `encodeURIComponent` rather than `URLSearchParams`, and this must not be "simplified" back. `URLSearchParams` encodes a space as `+`, and GramJS screens every link in an outgoing message against `/^@|\+|tg:\/\/user\?id=(\d+)/` to find mentions; the `\+` alternative is unanchored, so a single `+` anywhere in the URL makes it take the whole thing for a username, fail to resolve it, and **delete the link entity**. The symptom is the tell: the label renders cleanly and simply does nothing when tapped, while the short `t.me` links beside it keep working because they contain no `+`
- `html-escape.ts`: `escapeHtml` for Telegram's HTML parse mode. HTML rather than Markdown because only `&`, `<` and `>` carry meaning there, and `&` alone is common in real titles and venue names ("D&D Open Tables", "Grape Wine & Kitchen"); an unescaped one makes Telegram reject the whole batch, and Markdown would need a larger dialect-dependent escape set for the same job
- `calendar-link.ts`: Builds the `➕` Google Calendar prefill URL both reporters render. Lives in presentation, not domain, because it is pure rendering — unlike `formatLocation`, nothing downstream reads it. Uses Google's `render?action=TEMPLATE` endpoint, which needs no key or OAuth. Two judgements are baked in: an event's end is never stated in an announcement, so `ASSUMED_EVENT_DURATION_HOURS` (2) fills the range the endpoint requires; and a time-less event becomes an *all-day* entry rather than a block at the noon `parseEventDateTime` parked it at, since the day is all the post actually claimed. `dates` is appended outside `URLSearchParams` so its `/` separator stays literal

**Authentication** (`data/telegram-client.ts`):
- Uses persistent session storage in `.telegram-session` file
- First run requires phone verification via readline prompts, subsequent runs are automatic
- Session saved only after successful login

**Caching System** (`data/cache.ts`):
- Comprehensive caching with descriptive cache store names
- Eight separate cache stores:
  - `telegram_messages`: Raw Telegram messages per source (step 1) - assumes message immutability
  - `digest_splits`: Per-event fragments a roundup post was split into (step 3) - an empty array is a real answer, "the model read this and it is not a digest", and is distinct from a missing key, "never asked". Without that distinction every non-digest among the candidates would be re-sent on every run, and the gate deliberately over-selects
  - `messages`: Event detection results (step 4) - stores `{ isEvent, confidence }`, the model's verdict and score *before* any threshold
  - `event_type_classification`: Event type classification results (step 5) - stores `{ type, confidence }` as the model returned it; `minEventClassificationConfidence` is applied on read
  - `scheduled_events`: Schedule filtering and datetime extraction (step 6)
  - `event_locations`: Venue/address extraction and location match (step 7) - stores `EventLocation | null` as the model returned it, `null` being its "names no place" and also an event it gave no usable line for on two askings; `minLocationConfidence` and `includeEventsWithoutLocation` are applied on read
  - `matching_interests`: Interest matching results (step 8) - stores every match the model named against a configured interest with its confidence, below the threshold too; `minInterestConfidence` is applied on read. An empty reply is not stored, so it is asked again rather than read as "no interest matched". Entries written before this held only the matches at or above the threshold of their day, so lowering it cannot revive a match they dropped
  - `events`: Final event object conversion (step 10)
- Message caching strategy: Fetches only new messages since last cached timestamp using minId parameter, combines with cached messages
- Cache keys use message links + hashed preferences for efficient storage
- Hash-based keys prevent cache bloat while maintaining preference isolation

### Important Implementation Details

**Interest Matching:** Uses comprehensive GPT guidelines with mandatory matching rules for specific patterns (e.g., "айти нытьё" → IT networking, karaoke → social events). **Confidence scoring** ensures only high-quality matches: GPT assigns 0.0-1.0 confidence scores to each interest match, with only matches ≥ `minInterestConfidence` (default: 0.75) included in results. This reduces over-matching from ~8% to <3%. **Validation layer** (implemented in `domain/services/interest-matcher.ts`) ensures GPT-returned interest indices are validated against the actual user interest list (filters invalid indices and warns about them), preventing hallucinated categories like "Cultural interests" or "EdTech" from polluting results. Events are processed individually (not batched) to ensure accurate validation.

**Date Handling:** Single source of truth in `normalizeDateTime()` function (`shared/date-utils.ts`) handles GPT's inconsistent date format responses. Normalizes both "dd MMM yyyy HH" and "dd MMM yyyy HH:mm" formats.

**GPT Response Parsing:** Robust parsing handles both structured responses and prose responses like "No messages match any interests."

**Rate Limiting:** 1-second delays between GPT calls via `delay()` function in `shared/batch-processor.ts`. Batch processing with configurable batch sizes (defaults: event detection 16, event type classification 16, schedule filtering 16, event description 3). Interest matching processes events individually for accurate validation.

**Two-Stage GPT Processing:**
1. Basic event detection (`domain/services/event-detector.ts`) - Identifies genuine event announcements
2. Event type classification (`domain/services/event-classifier.ts`) - Classifies as offline/online/hybrid and applies filtering

**Event Type Detection:** GPT classifies each event as offline (in-person), online (virtual), or hybrid, stored in DigestEvent.event_type_classification field (EventTypeClassification contains both type and confidence score). Classification uses explicit indicators:
- **Offline**: Physical addresses, venue names, city names, Google/Yandex Maps links, office locations
- **Online**: Zoom/Google Meet links, explicit "online" mentions, webinar URLs
- **Hybrid**: Events offering both physical and online participation options

**Online Events Filter:** When `skipOnlineEvents` is enabled (default), only events with physical attendance options are included:
- ✅ **offline events** (in-person only) - always included
- ✅ **hybrid events** (both in-person and online options) - included because they offer physical attendance
- ❌ **online events** (virtual only) - excluded

This filtering happens during the type classification stage in `domain/services/event-classifier.ts`.

## Environment Setup

Required environment variables (see `.env.example`):
- `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_PHONE_NUMBER` - Telegram API credentials
- `OPENAI_API_KEY` - OpenAI API key for the gpt-6-luna model

Optional, used only by the source-discovery scripts (the digest itself runs without it):
- `TELEGRAM_ARCHIVE_DB` - path to the local Telegram archive that `discover-sources.ts discover` mines. **No default**, deliberately: an export lives wherever its owner put it, usually outside the repo, so a default would be one machine's directory layout committed to a shared file. Create an archive with `scripts/export-telegram.ts` (see below) or point at an existing export. Both `discover-sources.ts` and `expand-sources.ts` call `dotenv.config()`, so `.env` is enough — no need to export it in the shell

Optional, used only by the model evals:
- `EVAL_FIXTURES_DIR` - directory holding the model evals' fixtures and their cache. **No default**, for the same reason as `TELEGRAM_ARCHIVE_DB`, and it must be outside the repo: the fixtures include messages from private groups

**Environment Variable Validation:** The application validates all required environment variables at startup before initializing clients. Missing variables will cause immediate failure with a clear error message referencing `.env.example`.

The `.telegram-session` file is automatically created and managed for persistent authentication.

## Cache Management

Cache is stored in `.cache/` directory with separate files per cache store:
- `.cache/telegram_messages.json`: Raw Telegram messages per source (step 1, assumes immutability)
- `.cache/digest_splits.json`: Digest splitting results (step 3, no preferences needed) - maps a candidate's link to its fragments, or to `[]` when the model judged it a single event
- `.cache/messages.json`: Event detection results (step 4, no preferences needed) - stores `{ isEvent, confidence }` as the model returned them. `minEventDetectionConfidence` is applied on *read*, so retuning the threshold re-judges already-seen messages with no GPT calls and no cache invalidation. Entries written before the score was stored are bare booleans and are read as a verdict with no confidence, so a legacy discard cannot be re-judged against a lowered threshold
- `.cache/event_type_classification.json`: Event type classification results (step 5, no preferences needed) - stores `{ type, confidence }` as the model returned it. `minEventClassificationConfidence` is applied on *read*, so retuning the threshold re-judges already-classified events with no GPT calls. An event the model returned no line for is stored as offline with a deliberately low stand-in confidence (`FALLBACK_CLASSIFICATION_CONFIDENCE`), which the default threshold rejects — an unanswered event is not a confident one
- `.cache/scheduled_events.json`: Schedule filtering results (step 6, no preferences in cache key)
- `.cache/event_locations.json`: Location extraction and matching results (step 7, includes locations hash, and a hash of the roundup for a step 3 fragment and a hash of the message's `source`)
- `.cache/matching_interests.json`: Interest matching results (step 8, includes interests hash)
- `.cache/events.json`: Final event objects (step 10, includes interests hash)
- `.cache/resolved_entities.json`: Resolved Telegram channel entities, owned by `data/entity-cache.ts` (not part of the `Cache` class)
- `.cache/reported_events.json`: Events already delivered, per recipient, owned by `data/reported-events-store.ts` (not part of the `Cache` class). Maps each recipient id (`IMessageSource.recipientId` of `sendEventsRecipient`) to the `originId`s delivered to it. Not a cache but state — deleting it makes every event in the fetched message window look undelivered, and the next run sends them all again
- `.cache/source_yield_history.json`: Per-source yield observations, owned by `scripts/discover-sources.ts prune`. Not a cache but state — it is the accumulated evidence that a source is dead, and deleting it resets every source's history to nothing, which is indistinguishable from every source being healthy

**Clearing the cache:** delete only the seven GPT stores (`digest_splits`, `messages`, `event_type_classification`, `scheduled_events`, `event_locations`, `matching_interests`, `events`). Keep `telegram_messages.json` — re-fetching all sources is slow and risks Telegram FLOOD_WAIT. Keep `resolved_entities.json` — deleting it re-resolves every channel and triggers the ResolveUsername flood it was added to prevent. Keep `source_yield_history.json` — it is prune evidence, not a cache. Keep `reported_events.json` — it is the record of what each recipient has already been sent.

**Caching model output vs. policy:** a store should hold what the model returned, not what the configuration then decided. Step 4 keeps the raw confidence and applies `minEventDetectionConfidence` on read; step 5 likewise keeps the `{ type, confidence }` verdict and applies `minEventClassificationConfidence` on read; step 6 keeps `{ datetime, timeKnown }` as parsed from the answer and applies `includeEventsWithoutTime` on read; step 7 keeps the extracted `EventLocation` and applies both `minLocationConfidence` and `includeEventsWithoutLocation` on read; step 8 keeps every match the model named with its confidence and applies `minInterestConfidence` on read. Caching the *decision* instead has a second cost beyond the wasted GPT calls, which is how it was found in step 5: a rejected verdict was never stored, so every run re-asked and the model's answer drifted across the threshold, making the step's output depend on whether it had run before. None of those options belongs in a cache key — a setting that only filters model output must never force GPT calls to be repeated. `locationFilter` is the exception that proves the rule: the model is shown the list and returns an index into it, so it is a genuine prompt input and belongs in the key, exactly as `userInterests` does for steps 8 and 10. `createListScopedKey` in `data/cache.ts` is the shared helper for both. A message's `source` is in step 7's key for the same reason: it is shown to the model on the `[posted in: ...]` line, and a venue the post names with no city is placed by that line alone, so an answer cached while the line read `@handle` must not be served once it reads the channel's title. The cost is twofold. A renamed channel re-asks step 7 for its posts. And because the pipeline stamps a source on every message, every `event_locations` entry written before the source was in the key is unreachable: the first run after that change asked step 7 afresh for every event, including those from display-name sources whose hint had been the title all along, and the old entries stay in the file unread. Only a message with neither a source nor a roundup — a test's, a fixture's — keeps the key it had. The roundup a step 3 fragment was split from is in the key on the same ground, the model being shown it (see step 7 above). Both reach the two store methods as one required argument, the message's hints, which a message itself satisfies, so that a caller cannot omit them and silently read a different entry from the one the step wrote.

**AI-variant cache keys:** every GPT store's key includes a hash of the model (`GPT_MODEL`), that step's effective reasoning effort, and that step's prompt text. Changing any of them re-runs only the affected step, and different configurations coexist in the same file — which is what makes reasoning-effort A/B runs cheap to repeat.

**Message Caching Strategy:**
- Messages are assumed to be immutable once published
- Uses `minId` parameter to fetch only messages with ID greater than the last cached message ID
- Extracts last message ID from cache, passes as minId to Telegram API
- Combines cached and newly fetched messages, removing duplicates by message link
- Significantly reduces Telegram API calls on subsequent runs

**Cache Type Safety:**
- All cache getter methods return `T | undefined` (not `null`) for missing values
- `undefined` consistently represents "not found in cache"
- Cache operations throw errors on save failures rather than silently failing

Cache keys include relevant user preferences to ensure correct invalidation when settings change. Each cache store is maintained in its own file for better organization and independent management.

## Debug Files

When `writeDebugFiles` is enabled (default: false), the tool writes detailed debug information to the `debug/` directory:
- `digest_splitting.json`: Roundup posts split into one message per event (step 3). `skipped_truncated` counts candidates whose batch was cut off and therefore never judged — kept apart from `single`, which would otherwise read as the model having answered. Holds **candidates only** — a message showing none of the gate's digest signals is never offered to the model, so it has no entry and reaches detection unchanged. `total_entries` is therefore the gate's output, not the step's input
- `event_detection.json`: GPT filtering to identify single event announcements (step 4)
- `event_classification.json`: GPT classification of events as hybrid/offline/online with prompts and responses (step 5)
- `schedule_filtering.json`: Schedule filtering and datetime extraction results (step 6)
- `location_filtering.json`: Venue/address extraction and location matching, with a `discard_reasons` histogram (step 7)
- `interest_matching.json`: Interest matching results showing which events matched which interests (step 8)
- `event_description.json`: Event description generation with extracted titles and summaries (step 10)

Debug files include GPT prompts, responses, cache status, and detailed statistics. Use for troubleshooting event detection, interest matching accuracy, or understanding GPT's decision-making process.

**Every input gets an entry.** A step's debug file has to account for each event it was handed, kept or dropped, so that `total_entries` reconciles with the count the step logged and `discard_reasons` is a complete census of where the rest went. The discard branches are the easy ones to forget, because the cache write happens regardless: a missing entry costs no GPT calls and shows up only as an event that vanished without explanation. Step 6's `recordNoDateFound` exists for that reason — it is shared by the four paths that can fail to date an event (cached null, an `unknown` answer, a line the model omitted, and an empty reply), all of which previously returned bare from at least one of them.

## Architecture Principles

The codebase follows **Clean Architecture** and **DDD** principles:

1. **Separation of Concerns**: Business logic (domain), use cases (application), external systems (data), configuration, and presentation are clearly separated
2. **Single Responsibility**: Each module has one clear purpose
3. **Dependency Injection**: Domain services accept interfaces as parameters, application layer uses constructor injection, bootstrap layer instantiates concrete implementations
4. **Dependency Inversion**: Domain defines interfaces (`IAIClient`, `ICache`, `IMessageSource`, `IReportedEvents`), outer layers implement them
5. **No Code Duplication**: Shared logic extracted to utilities and services
6. **Constants Management**: Configuration constants are centralized in `config/constants.ts` with documented rationale. Operation-specific constants (like `GPT_MODEL`, `RATE_LIMIT_DELAY`, `DATE_FORMAT`) stay co-located with their usage context for better maintainability
7. **YAGNI Principle**: No DI containers (simple constructor injection suffices), Config type not abstracted (stable, unlikely to change)

**Note on Architecture:** This codebase follows Clean Architecture principles with dependency injection for all infrastructure concerns. Domain services accept interfaces (`IAIClient`, `ICache`) as parameters, the application layer (`EventPipeline`) receives interface instances via constructor injection, and the bootstrap layer (`index.ts`) instantiates concrete implementations. The only pragmatic deviation is that domain services directly import the `Config` type from outer layers rather than abstracting it behind an interface, as configuration is stable and unlikely to change implementation.

## Key File Locations

When working with specific functionality, refer to these files:

- **Add/modify event detection logic**: `domain/services/event-detector.ts`
- **Change event type classification**: `domain/services/event-classifier.ts`
- **Modify schedule matching**: `domain/services/schedule-matcher.ts`
- **Update interest matching**: `domain/services/interest-matcher.ts`
- **Change event description generation**: `domain/services/event-describer.ts`
- **Add new configuration options**: Start with `config/types.ts`, then `config/defaults.ts`, then `config/validator.ts`, then `config/args-parser.ts`
- **Modify GPT prompts**: `config/defaults.ts` (single source of truth)
- **Add new entity fields**: Relevant file in `domain/entities/`
- **Add new domain interfaces**: `domain/interfaces/` (IAIClient, ICache, IMessageSource, IReportedEvents)
- **Change caching logic**: `data/cache.ts` (implements ICache)
- **Modify Telegram fetching**: `data/telegram-client.ts` (implements IMessageSource)
- **Update OpenAI integration**: `data/openai-client.ts` (implements IAIClient)
- **Change pipeline orchestration**: `application/event-pipeline.ts` (uses all domain interfaces)
- **Add new presentation interfaces**: `presentation/event-reporter.interface.ts` (IEventReporter)
- **Modify output formatting**: `presentation/event-printer.ts` (implements IEventReporter)
- **Modify event sending logic**: `presentation/event-sender.ts` (implements IEventReporter)
- **Change the calendar link or its assumed duration**: `presentation/calendar-link.ts`
- **Tune duplicate detection**: `domain/services/event-deduplicator.ts` (the similarity threshold is a constant at the top)
- **Change digest splitting**: `domain/services/digest-splitter.ts` (the candidate gate is `MIN_DIGEST_SIGNALS`, `MIN_LEADING_ENTRIES` and the signal patterns at the top)
- **Change location extraction or filtering**: `domain/services/location-matcher.ts`
- **Discover new sources**: `scripts/discover-sources.ts` (offline archive mining; also `add` and `prune`, the only commands that write `config.yaml`) and `scripts/expand-sources.ts` (live Telegram discovery APIs; `verify` is the gate `add` consumes). The end-to-end runbook is the `source-discovery` skill in `.claude/skills/`
- **Create the archive discovery mines**: `scripts/export-telegram.ts` — step 0, and the reason discovery is usable on a fresh checkout at all. Writes a SQLite archive of your own dialogs holding **only the seven columns `discover` reads**; everything else Telegram returns is dropped rather than kept, since an unread copy of private messages on disk is a liability with no upside. Chat `type` uses Telegram Desktop's JSON-export vocabulary (`personal_chat`, `private_group`, `private_supergroup`, `channel`, `saved_messages`) and `forwarded_from_id` keeps its `channel<id>`/`user<id>` shape, because `discover` keys `NOT_ADDABLE_TYPES` on the former and filters the forward graph with `LIKE 'channel%'` on the latter — an archive from Telegram's own exporter has to stay readable by the same queries. Three judgements worth knowing: private chats are **excluded by default** (`--include-personal` opts in) because they are the bulk of a dialog list and the most sensitive part of it, and `discover` cannot act on them anyway — `personal_chat` is in `NOT_ADDABLE_TYPES`, so the best it can say is "follow the channel behind this instead"; the export is **incremental and resumable** via a `max_message_id` per chat in an `export_state` table, mirroring the digest's `minId` strategy, which matters because a full sweep is thousands of MTProto calls and *will* meet the budget or a `FLOOD_WAIT` partway; and it **refuses to write into a database it did not create** (detected by the absence of `export_state`), because appending to a richer pre-existing schema would find `CREATE TABLE IF NOT EXISTS` a no-op, then duplicate rows on every rerun since such a table has no `UNIQUE (chat_id, message_id)`. For the same reason `--out` does *not* default to `TELEGRAM_ARCHIVE_DB`: that variable names the archive discovery **reads**, and pointing a writer at it by default aims the script at a file it must not touch
- **Add or remove a source**: never hand-edit `config.yaml` for this. Run `expand-sources.ts verify` then `discover-sources.ts add`: the channel-vs-group bucket and duplicate-under-another-label are both unknowable offline. `fetchMessagesFromSource` type-checks only the display-name branch, so a *display-name* entry in the wrong list silently fetches nothing forever, with no symptom in the logs, while an `@handle` entry in the wrong list still fetches but with the wrong message limit (the other list's `maxGroupMessages` or `maxChannelMessages`) and the wrong cache-key prefix. A config entry is a handle *or* a display name, and only the resolved `username`/`c/<id>` identity — what the message cache is keyed on — makes two entries comparable
- **Change debug file output**: `shared/debug-writer.ts`
- **Add environment variable validation**: `src/index.ts` (validateEnvironmentVariables function)

# important-instruction-reminders
Do what has been asked; nothing more, nothing less.
NEVER create files unless they're absolutely necessary for achieving your goal.
ALWAYS prefer editing an existing file to creating a new one.
NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested by the User.
