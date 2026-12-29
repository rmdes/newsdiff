# Corpus: testing NewsDiff against many outlets

One instance's feeds are not a standard. This tooling keeps a local collection
of real article pages from news outlets around the world and replays them
through the real pipeline (extractor → differ → noise filter → furniture rule),
so a change to any of them can be measured before it ships.

No database, Redis or running app is needed.

## Workflow

```bash
npm run corpus:collect              # first run: picks 15 recent articles per outlet
# …wait: 30 minutes, a few hours, overnight…
npm run corpus:collect              # every later run re-fetches the same articles
npm run corpus:replay -- --detail   # what changed, and what NewsDiff would show or hide
```

Changing the filter or the extractor:

```bash
npm run corpus:replay -- --json=/tmp/before.json
# …edit the code…
npm run corpus:replay -- --compare=/tmp/before.json   # lists every verdict that flipped
```

Raw HTML is what is stored, so old rounds can always be replayed through new
code. Extraction is cached per round and per version of `extractor.ts`.

A collection follows a fixed set of articles. Start another for fresh ones —
`npm run corpus:collect -- 2027-01-breaking` — and pass the same name to replay.
`--from=<round> --to=<round>` picks the rounds (default: first and latest);
`--per-outlet=N` sets the size of a new collection.

## Labels: scoring the code

Reading a change and deciding what it is, is the expensive part — so record it.
`<collection>/labels.json`:

```json
{
	"irishtimes/0|2026-12-28T16-54Z|2026-12-29T11-00Z": "noise",
	"globeandmail/1|2026-12-28T16-54Z|2026-12-29T11-00Z": "edit"
}
```

Replay then reports **real edits hidden** (must be 0 — NewsDiff never hides a
real edit) and **noise shown** (the number to drive down).

## Where things live

| | |
|---|---|
| `feeds.json` | The outlets. Add any feed: name, language, URL. Committed. |
| `$CORPUS_DIR` (default `.corpus/`, git-ignored) | The fetched pages. Publishers' content: never commit it. |
| `collect.ts`, `replay.ts` | The two commands. |

Set `CORPUS_DIR` to keep the corpus outside the checkout (it survives worktrees
and clones that way). Expect roughly 1 GB per ten rounds at 15 articles per outlet.

## Limits

- Fetches use the poller's User-Agent, so outlets that block NewsDiff are
  missing here too (the collect report shows which).
- Replay approximates the poller: an article's siblings are the collection's
  other articles from the same outlet, not a feed's 20 most recent.
- The feed-polling, database and posting path is not exercised; that is what
  the unit tests and a staging deployment are for.
