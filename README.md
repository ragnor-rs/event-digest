# Event Digest

A TypeScript CLI that reads your Telegram channels and groups and turns them into a short, personal digest of upcoming events — filtered by your interests, your free time and your city.

Event announcements are scattered across dozens of channels, chats and weekly roundup posts, in several languages. This tool reads them all, keeps the real announcements, and gives you one list with a date, a venue, a summary and an add-to-calendar link for each.

*How the pieces fit: messages come from Telegram, the pipeline asks OpenAI about them, and the digest goes to your console or to a Telegram chat.*

```mermaid
flowchart LR
    TG[Telegram channels and groups] --> P[10-step pipeline]
    P <--> AI[OpenAI]
    P <--> C[(.cache)]
    P --> OUT{Recipient set?}
    OUT -- no --> CON[Console]
    OUT -- yes --> MSG[Telegram message]
```

## Features

- **Finds real announcements** among chat noise, and splits roundup posts ("this weekend: …") into one event each
- **Matches your interests** with a confidence score, so loosely related events stay out
- **Fits your week**: keeps only events in your free timeslots and, optionally, in your city
- **Collapses duplicates** when several channels repost one event
- **Add to calendar** on every event — a Google Calendar link, no key or setup
- **Prints to the console or sends to Telegram**, never sending the same event to a recipient twice
- **Cheap to rerun**: messages are fetched incrementally and every model answer is cached
- **Grows its own source list** with the [source-discovery tools](docs/finding-sources.md)

## Quick start

You need Node.js, [Telegram API credentials](https://my.telegram.org) and an [OpenAI API key](https://platform.openai.com).

```bash
git clone https://github.com/ragnor-rs/event-digest.git && cd event-digest
npm install
cp .env.example .env                    # fill in the four values below
cp config.example.yaml config.yaml      # list your channels, interests and timeslots
npm run dev
```

```env
TELEGRAM_API_ID=...
TELEGRAM_API_HASH=...
TELEGRAM_PHONE_NUMBER=...
OPENAI_API_KEY=...
```

The first run asks for the login code Telegram sends you (and your 2FA password, if set), then saves the session to `.telegram-session`. Later runs log in on their own. Keep that file private: it is a logged-in Telegram session.

## Example output

```
=== EVENT DIGEST (September 30, 2025) ===

1. Tech Meetup
   📅 30 Sep 2025 19:00
   📍 Impact Hub — Egnate Ninoshvili St 8
   🏷️ Technology
   📝 Monthly meetup for tech enthusiasts to share knowledge and network.
   🔗 https://t.me/tech_meetups/12345, https://t.me/city_events/67891
   ➕ https://calendar.google.com/calendar/render?action=TEMPLATE&text=Tech%20Meetup&...

2. Autumn Jam Session
   📅 02 Oct 2025 (time unspecified)
   🏷️ Jazz music and jazz concerts
   📝 An open jam session for local musicians; the hour is still to be announced.
   🔗 https://t.me/city_events/67890
   ➕ https://calendar.google.com/calendar/render?action=TEMPLATE&text=Autumn%20Jam%20Session&...

Total events found: 2
```

Event 1 was posted in two channels and merged into one entry, so it has two links. Event 2 named no time and no venue, so it has no `📍` line. Sent to Telegram, each event keeps its `📅 📍 🏷️ 📝` lines, but the title links to the announcement, `➕ Add to calendar` hides the calendar URL behind its label, and there is no `🔗` line or total. A long digest arrives as several messages of `sendEventsBatchSize` events, each header ending `— Batch N/M`.

## How it works

*The ten steps, in order. Each one drops what is named on its arrow. Blue steps ask the model; the rest are plain code.*

```mermaid
flowchart TD
    S1[1. Fetch messages] --> S2[2. Cue filter]
    S2 -- no date or time words --> X1((✗))
    S2 --> S3[3. Split roundups]
    S3 --> S4[4. Detect events]
    S4 -- not an event announcement --> X2((✗))
    S4 --> S5[5. Classify online or offline]
    S5 -- online only, or classification unsure --> X3((✗))
    S5 --> S6[6. Extract schedule]
    S6 -- past, undated or outside your timeslots --> X4((✗))
    S6 --> S7[7. Match location]
    S7 -- outside your locations --> X5((✗))
    S7 --> S8[8. Match interests]
    S8 -- no interest matched --> X6((✗))
    S8 --> S9[9. Deduplicate]
    S9 -- duplicate posting --> X7((✗))
    S9 --> S10[10. Describe]
    S10 -- no description returned --> X8((✗))
    S10 --> D[Digest]
    classDef ai fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class S3,S4,S5,S6,S7,S8,S10 ai
```

1. **Fetch** new messages from each source since the last run.
2. **Cue filter** keeps messages that mention a date or time.
3. **Split roundups**: a post listing several events becomes one message per event.
4. **Detect** which messages announce a single event.
5. **Classify** each event as offline, online or hybrid. Online-only events are dropped by default.
6. **Schedule**: find the start and keep upcoming events in your timeslots. An event with a date but no time is kept.
7. **Location**: find the venue and keep events in your `locationFilter` places.
8. **Interests**: match each event to your `userInterests`.
9. **Deduplicate** the same event posted by several sources.
10. **Describe** each event with a title and a one-line summary.

## Configuration

Settings come from `config.yaml` (or a file given with `--config=my.yaml`). Any setting can be overridden for one run on the command line, e.g. `npm run dev -- --verbose-logging true`. [`config.example.yaml`](config.example.yaml) documents every option, including batch sizes, per-step reasoning effort and custom prompts. The ones you are most likely to change:

| Option | Default | What it does |
|---|---|---|
| `channelsToParse`, `groupsToParse` | — | Sources: `@username`, or a display name for a private chat you have joined |
| `userInterests` | — | Topics you want events about |
| `weeklyTimeslots` | — | When you are free: `"6 14:00"` is Saturday from 14:00 (0 is Sunday) |
| `locationFilter` | none | Places to keep events from, e.g. `["Tbilisi"]` |
| `maxChannelMessages`, `maxGroupMessages` | 100, 200 | Messages read per source (200, 800 when neither is set) |
| `skipOnlineEvents` | `true` | Drop online-only events; hybrid events stay |
| `includeEventsWithoutTime` | `true` | Keep events with a date but no time |
| `includeEventsWithoutLocation` | `true` | Keep events that name no place |
| `splitEventDigests` | `true` | Split roundup posts into one event each |
| `deduplicateEvents` | `true` | Merge reposts of one event |
| `minInterestConfidence` | `0.75` | How sure an interest match must be |
| `reasoningEffort` | `low` | Model effort for every step: `none`, `low`, `medium`, `high`, `xhigh` |
| `sendEventsRecipient` | none | `@username` or chat id to send the digest to, instead of printing it |
| `writeDebugFiles`, `verboseLogging` | `false` | Per-step JSON in `debug/`; detailed logs |

### Writing good interests

1. **Be specific.** `"Jazz concerts"` matches; `"Music"` is too broad to match well.
2. **Parentheses clarify, they do not list alternatives.** `"Abstract Hip Hop (instrumental beats)"` is one interest.
3. **Split broad categories**: `"Drum and Bass"` and `"Electro Swing"`, not `"Electronic music (various)"`.
4. **State the context**: `"Professional networking (tech)"` and `"Social gatherings"` are different interests.
5. **Exclude what keeps slipping in**: `"Neural mechanisms — EXCLUDE: nutrition, wellness"`.

`writeDebugFiles: true` writes `debug/interest_matching.json`, which shows each match and its confidence.

### Public and private sources

- `@username` looks a public channel or group up directly.
- A display name (`"My Private Group"`) is searched among the chats you have joined (case-insensitive, partial match), so it works for private ones too. Put a channel in `channelsToParse` and a group in `groupsToParse`; a display name in the wrong list fetches nothing.

## Finding new sources

The `scripts/` directory proposes candidate channels from your own Telegram history and Telegram's recommendations, checks each one live, and adds the survivors to `config.yaml`:

```bash
npx ts-node scripts/discover-sources.ts discover   # rank candidates (needs an archive, see the guide)
npx ts-node scripts/expand-sources.ts similar      # channels similar to yours
npx ts-node scripts/expand-sources.ts verify       # required before add
npx ts-node scripts/discover-sources.ts add        # write them to config.yaml
npx ts-node scripts/discover-sources.ts prune      # after a few runs: comment out sources that never yield
```

`add` writes only what `verify` resolved. `discover`, `add` and `prune` work offline; every `expand-sources.ts` command, the archive export and a digest run open the one Telegram session, so never run two of those at once. The full guide, with the archive export and every caution, is [docs/finding-sources.md](docs/finding-sources.md).

## Calendar links

`➕` opens Google Calendar's create form already filled in; nothing is saved until you confirm. Announcements rarely state an end, so the entry lasts **two hours**. An event with no stated time becomes an **all-day** entry.

## Costs and caching

- Messages are fetched incrementally, and every model answer is cached in `.cache/`, keyed by the model, the step's reasoning effort and its prompt. Changing one of those reruns only that step.
- Confidence thresholds and the `include…` options are applied when reading the cache, so changing them costs no model calls.
- To clear the cache, delete only the model-answer stores (CLAUDE.md lists them). **Keep** `telegram_messages.json`, `resolved_entities.json`, `reported_events.json` and `source_yield_history.json`: they hold fetched messages, resolved channels, what has been sent to each recipient and the prune evidence.

## Development

```bash
npm run build    # compile to dist/
npm run start    # run the compiled build
npm run dev      # run from source with ts-node
npm test         # quality evals for the steps that make no model calls
npm run check    # format, lint, build and evals: what CI runs
```

[CLAUDE.md](CLAUDE.md) holds the architecture, each step in depth, the cache stores, the debug files and the model evals.

## License

MIT — see [LICENSE](LICENSE).
