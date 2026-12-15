# Finding sources

`channelsToParse` and `groupsToParse` are the digest's whole input, and filling
them by hand means remembering every event channel you ever joined. The
`scripts/` directory automates that: it proposes candidates, verifies each one
live, writes the survivors into `config.yaml`, and later comments out the ones
that never produced anything.

Everything here is optional — a hand-written config works fine — and nothing
joins a channel or posts a message. Every command reads.

*The source loop: propose candidates, verify them live, add them, then prune what never yields.*

```mermaid
flowchart LR
    A[export archive] --> B[discover, similar, folders]
    B --> C[verify live]
    C --> D[add to config.yaml]
    D --> E[digest runs]
    E --> F[prune]
    F -. comments out dead sources .-> D
```

## Step 0: Create an archive (once)

Candidate mining reads a local SQLite archive of your own dialogs:

```bash
npx ts-node scripts/export-telegram.ts            # writes debug/telegram-archive.db
npx ts-node scripts/export-telegram.ts --dry-run  # report what it would export
```

Then point `TELEGRAM_ARCHIVE_DB` at it in `.env`. Worth knowing:

- **Private chats are excluded by default.** They are most of a dialog list and
  the most sensitive part of it, and mining cannot act on them anyway — a DM is
  never addable as a source. `--include-personal` opts in.
- **It stores only the seven columns the miner reads** — chat name and type,
  message id, date, text, and the three forwarding fields. Nothing else Telegram
  returns is written to disk.
- **It is incremental and resumable.** A full sweep is thousands of API calls,
  so it will likely stop at the call budget; rerun and it continues where it
  stopped. Calls are spaced 2.5s and the first `FLOOD_WAIT` aborts.
- **It will not write into a database it did not create**, so it cannot append
  to an export you made another way.

If you already have a Telegram export in this schema, skip step 0 and point
`TELEGRAM_ARCHIVE_DB` at it.

## Steps 1–4: Propose, verify, add

```bash
npx ts-node scripts/discover-sources.ts discover   # rank candidates from the archive (offline)
npx ts-node scripts/expand-sources.ts similar      # channels sharing your channels' audience
npx ts-node scripts/expand-sources.ts folders      # contents of shared folders you were sent
npx ts-node scripts/expand-sources.ts verify       # resolve each candidate live  ← required
npx ts-node scripts/discover-sources.ts add        # write the survivors to config.yaml
```

`verify` is not optional, and `add` refuses to write anything it has not
resolved. Two things are invisible offline and only a live lookup settles them:
which list an entry belongs in (a display name in the wrong one silently fetches
nothing forever), and whether a candidate is a chat you already monitor under a
different label — `"Musicians in Tbilisi"` and `"@musicians_in_tbilisi"` are one
chat wearing two names.

`add` backs `config.yaml` up first, and edits it textually so its comments
survive. Each new source starts with an empty cache, so the next run fetches its
whole window and pays for all of it; the run after that is incremental.

## Steps 5–6: Run the digest, then prune

```bash
npm run dev                                       # produce evidence
npx ts-node scripts/discover-sources.ts prune     # comment out what never yields
```

Run `prune` after digest runs. It needs **3 observations** before judging
anything, because one quiet week is not a dead source, and it comments sources
out rather than deleting them — a deleted line gets rediscovered and re-added on
the next sweep. `yield` reports the same numbers read-only.

Skipping this step is how the GPT bill grows without the digest improving.

## Cautions

- These all open `.telegram-session`: every `expand-sources.ts` command
  (`similar`, `folders`, `verify`, `resolve`), a digest run, and the
  `export-telegram.ts` export. **Never run two at once.**
- If a command aborts on `FLOOD_WAIT`, stop — do not rerun it. Unfinished
  candidates are reported as `unattempted`; pick them up another day.
- Never delete `config.yaml.bak-*`, the only way back from a bad `add`, nor the
  cache files the readme's [Costs and caching](../README.md#costs-and-caching)
  section says to keep — among them the prune evidence and the resolved
  channels that prevent a resolve flood.
- A high mining score predicts event density; it does not measure it. A new
  source is **untested** until it has run and been pruned against.

Agent users: `.claude/skills/source-discovery/` is the full runbook.
