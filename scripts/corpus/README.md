# Corpus: testing NewsDiff against many outlets

One instance's feeds are not a standard. Someone deploying NewsDiff may follow
any news organization in the world, so the extractor and the noise filters are
judged against a local collection of real article pages from about 60 outlets
in a dozen languages — the **corpus**.

The corpus answers one question: *between two fetches of the same article, what
changed, and would NewsDiff show it or hide it?* Two numbers come out of it:

- **real edits hidden** — must be 0. NewsDiff never hides a real edit.
- **noise shown** — changes that are not edits (ticking timestamps, promo
  links, banners) but would be shown and posted. The number to drive down.

No database, Redis or running app is needed. Everything runs from the checkout.

## Contents

1. [Concepts](#concepts)
2. [Setup](#setup)
3. [Procedures](#procedures)
   - [Start a collection](#1-start-a-collection)
   - [Add a round](#2-add-a-round)
   - [See what changed](#3-see-what-changed)
   - [Label the changes](#4-label-the-changes)
   - [Change the filter or extractor safely](#5-change-the-filter-or-extractor-safely)
   - [Investigate one article](#6-investigate-one-article)
   - [Add or fix an outlet](#7-add-or-fix-an-outlet)
4. [Command reference](#command-reference)
5. [Files and formats](#files-and-formats)
6. [How replay differs from production](#how-replay-differs-from-production)
7. [Troubleshooting](#troubleshooting)
8. [Rules](#rules)

## Concepts

| Term | Meaning |
|---|---|
| **Outlet** | One feed in `feeds.json`, e.g. `spiegel`. |
| **Collection** | A fixed set of articles (some per outlet) that is followed over time. Named, e.g. `wide`. |
| **Round** | One fetch of every article in a collection, named by its UTC time, e.g. `2026-12-29T12-01Z`. |
| **Article key** | `<outlet>/<n>`, e.g. `spiegel/2` — the n-th article of that outlet in the collection. Stable across rounds. |
| **Change** | An article whose extracted title or text differs between two rounds. |
| **Furniture** | Lines an article shares with the outlet's other articles (rails, banners). See `src/lib/server/services/furniture-lines.ts`. |
| **Label** | A human verdict on one change: `edit` or `noise`. |

A collection never gains new articles: its value is that the *same* pages are
fetched again and again. For fresh articles, start a new collection.

## Setup

The pages are publishers' content and are never committed. They live in
`$CORPUS_DIR`, which defaults to `.corpus/` in the checkout (git-ignored).

Keep the corpus **outside** the checkout so it survives worktrees and clones:

```bash
export CORPUS_DIR=~/code/newsdiff/corpus     # put this in your shell profile
```

Every command below assumes this variable is set. Without it you get an empty
`.corpus/` and "needs two rounds" errors.

`npm install` is the only other requirement (Node 22).

## Procedures

### 1. Start a collection

```bash
npm run corpus:collect -- <name> --per-outlet=15
```

- Reads every feed in `feeds.json`, takes the newest 15 articles of each, saves
  the list to `<name>/urls.json` and fetches the pages as the first round.
- Takes about 10 minutes and 300 MB for 60 outlets × 15 articles.
- Prints one line per outlet: `spiegel: 15/15`, or why it failed (`feed 403`).
- Use 15 or more per outlet: the furniture rule needs at least three sibling
  articles, and behaves like production only with many.
- Name collections by purpose or date: `wide`, `2027-03-election-night`.

When to start a new one: the old collection's articles have gone stale (news
articles rarely change after a few days), or you want a particular news moment
(a breaking story is when live blogs, banners and fast edits appear).

### 2. Add a round

```bash
npm run corpus:collect -- <name>
```

The same command: once `urls.json` exists it re-fetches those articles.
`--per-outlet` is ignored from then on.

Useful intervals, because different noise appears at different speeds:

| Interval after the first round | What it reveals |
|---|---|
| 30 minutes | Ticking stamps ("7 minutes ago"), counters, rotating promos |
| 2–3 hours | First real edits, live-blog growth, banners |
| Overnight | Most real edits; "latest news" rails fully replaced; date rollovers |
| 2–3 days | Late corrections; pages that changed template or went behind a wall |

Three or four rounds in the first 24 hours is a good collection.

### 3. See what changed

```bash
npm run corpus:replay -- <name> 2>/dev/null
npm run corpus:replay -- <name> --detail 2>/dev/null          # with the changed lines
npm run corpus:replay -- <name> --from=<round> --to=<round> 2>/dev/null
```

`2>/dev/null` drops JSDOM's "Could not parse CSS stylesheet" chatter. Default
rounds are the first and the latest. The first replay of a round extracts every
page (a few minutes); after that it is cached.

Reading the output:

```
Collection "wide": 2026-12-29T12-01Z → 2026-12-30T08-00Z
587 articles compared, 140 changed: 121 shown, 19 hidden

SHOWN  globeandmail/1            title  own lines   6, furniture   0  [edit]
hidden irishtimes/0                     own lines   0, furniture   5  [noise]
SHOWN  nbc/1                            own lines   0, furniture  78  [noise — WRONG]
hidden thehindu/0           live        own lines  12, furniture   0
```

| Column | Meaning |
|---|---|
| `SHOWN` / `hidden` | NewsDiff's verdict: a shown change appears on the site and is posted. |
| `live` | The extractor detected a live blog (pure appends are hidden there). |
| `title` | The headline changed. |
| `own lines` | Changed lines that belong to the article. |
| `furniture` | Changed lines that the outlet's other articles also carry. |
| `[edit]` / `[noise]` | Your label, if any. `WRONG` = the verdict contradicts it. |

Quick reading: `own lines 0` and still `SHOWN` is almost always noise shown.
A `hidden` line with many own lines deserves a look with `--detail`.

### 4. Label the changes

Reading a change and deciding what it is, is the expensive part, so record it.
Create or extend `$CORPUS_DIR/<name>/labels.json`:

```json
{
	"irishtimes/0|2026-12-29T12-01Z|2026-12-30T08-00Z": "noise",
	"globeandmail/1|2026-12-29T12-01Z|2026-12-30T08-00Z": "edit"
}
```

The key is `<article key>|<from round>|<to round>`: a label belongs to one pair
of rounds, because the same article can have a real edit in one interval and
only noise in another.

How to decide:

- **edit** — anything a reader or the newsroom would call a change to the
  article: a fact, a number, a name, a quote, a headline, a correction, a typo
  fix, an added or removed paragraph. If the change contains an edit *and*
  noise, it is an `edit`.
- **noise** — the article itself did not change: a timestamp ticked, a "related"
  list rotated, a banner appeared, a photo credit or print footer changed.
- **Unsure** — leave it unlabelled. Do not guess.

Then replay again; the footer shows the score:

```
Labelled: 34 of 61
  real edits hidden: 0
  noise shown:       12 — cnbc/3 elmundo/3 haaretz/0 …
```

Labels are judgements about the pages, not about the code, so they stay valid
when the code changes. They are worth backing up along with the pages.

### 5. Change the filter or extractor safely

This is the main use of the corpus. Applies to `differ.ts`, `furniture*.ts`,
`extractor.ts`, and anything they call.

```bash
# 1. Verdicts before the change, for every collection you have
npm run corpus:replay -- wide --json=/tmp/wide-before.json 2>/dev/null | tail -4

# 2. Write a failing unit test for the case, then change the code (TDD as usual)

# 3. What did the change flip?
npm run corpus:replay -- wide --compare=/tmp/wide-before.json 2>/dev/null | tail -12
```

The last lines list every flipped verdict:

```
Compared with /tmp/wide-before.json: 3 verdict(s) flipped
  faz/2: shown → HIDDEN
  nbc/1: shown → HIDDEN
  smh/4: hidden → SHOWN
```

Then:

1. Read **every** `shown → HIDDEN` flip with `--detail`. Each must be noise.
   One real edit among them means the change is wrong, however much noise it
   removes.
2. Check the score: `real edits hidden` must still be 0.
3. Label the flips you read, so the next change is checked against them.
4. Put the before/after numbers in the commit message.

To compare two whole rule sets instead of before/after one edit — "does `main`
hide something this branch shows?" — use `--against`:

```bash
npm run corpus:replay -- wide --against=main --detail 2>/dev/null
```

It prints only the disagreements, then which side hides more labelled real edits.
The other revision is given the text without furniture, so the difference is the
wording rules alone (and time marks, which older revisions do not have).

An extractor change invalidates the extraction cache on its own (the cache is
keyed by a hash of `extractor.ts` and `time-marks.ts`). A change in another file
the extractor imports does not: delete the cache then — see [Troubleshooting](#troubleshooting).

### 6. Investigate one article

```bash
# The URL behind a key
node -e "console.log(require(process.env.CORPUS_DIR+'/wide/urls.json').spiegel[2])"

# The raw pages of two rounds
ls $CORPUS_DIR/wide/rounds/*/spiegel/2.html

# What the extractor made of them (cache file name varies with the extractor version)
node -e "
const fs=require('fs'), d=process.env.CORPUS_DIR+'/wide/rounds/2026-12-29T12-01Z/';
const f=fs.readdirSync(d).find(n=>n.startsWith('.extracted-'));
const p=JSON.parse(fs.readFileSync(d+f)).find(p=>p.outlet==='spiegel'&&p.index===2);
console.log(p.title, '\n', p.timeMarks, '\n', p.content)"
```

`timeMarks` lists the strings the page itself marks as times (`<time>`,
`datetime`) — what `services/time-marks.ts` lets the filter ignore when a whole
line is nothing else. A stamp missing from the list has no markup on that site.

To turn a finding into a regression test, copy the old and new lines into
`differ.test.ts` or `furniture.test.ts` as an `evaluateChange` / `isBoring`
case. Unit tests carry the rule; the corpus finds the cases.

### 7. Collect chosen pages (live blogs, one story, one outlet)

Feeds rarely carry live blogs, and never the ones you want. A collection can
also start from pages you pick:

```bash
mkdir -p "$CORPUS_DIR/live-2027-03-01"
cat > "$CORPUS_DIR/live-2027-03-01/urls.json" <<'JSON'
{
	"guardian_live": ["https://www.theguardian.com/world/live/..."],
	"bbc_live": ["https://www.bbc.com/news/live/..."]
}
JSON
npm run corpus:collect -- live-2027-03-01      # every run adds a round
```

- A group name is a folder name: lowercase letters, digits, underscore. It need
  not be in `feeds.json`.
- Find running live blogs on the outlets' front pages (`/live/`, `/liveblog/`,
  `direct-`, `diretta`). Pick them while they are running: a closed one no
  longer changes.
- Leave 30 to 60 minutes between rounds, and collect one last round after the
  blogs close: closing rewrites the headline and the summary.
- Al Jazeera and Le Monde load their entries with JavaScript; the extractor
  gets almost nothing from them.

### 8. Add or fix an outlet

Edit `feeds.json`:

```json
{ "name": "asahi", "lang": "ja", "url": "https://www.asahi.com/rss/asahi/newsheadlines.rdf" }
```

- `name` becomes a folder name: lowercase letters, digits, underscore.
- A new outlet only enters collections started afterwards.
- Prefer a general news or world feed over a niche one; aim for outlets,
  languages and site templates not yet covered.
- Outlets that refuse NewsDiff's User-Agent stay in the list on purpose: the
  collect report is the record of who blocks us.

## Command reference

```
npm run corpus:collect -- [collection] [--per-outlet=N]
```

| Argument | Default | |
|---|---|---|
| `collection` | `default` | Collection to create or add a round to. |
| `--per-outlet=N` | `15` | Articles per outlet. Only when the collection is created. |

```
npm run corpus:replay -- [collection] [--from=R] [--to=R] [--detail] [--json=FILE] [--compare=FILE]
```

| Argument | Default | |
|---|---|---|
| `collection` | `default` | Collection to replay. |
| `--from`, `--to` | first, latest | Round names, as listed in `<collection>/rounds/`. |
| `--detail` | off | Print up to 6 changed own lines per change. |
| `--json=FILE` | — | Save `{ "<article key>": hidden? }` for this run. |
| `--compare=FILE` | — | List verdicts that differ from a saved run. Same collection and rounds only. |
| `--against=REF` | — | Also judge every change with the wording rules of git revision `REF` (its `differ.ts`), and list only the changes the two judge differently. |

Environment: `CORPUS_DIR` (default `.corpus`).

## Files and formats

```
scripts/corpus/                      committed
  feeds.json                         the outlets
  collect.ts  replay.ts  shared.ts   the two commands
  README.md                          this file

$CORPUS_DIR/                         local only
  <collection>/
    urls.json                        { "<outlet>": ["<article url>", …] } — index = n in the article key
    labels.json                      { "<outlet>/<n>|<from>|<to>": "edit" | "noise" }   (hand-written)
    rounds/
      <YYYY-MM-DDTHH-MMZ>/
        <outlet>/<n>.html            raw page as served
        .extracted-<hash>.json       cache: extractor output per page; safe to delete
```

Raw HTML is the source of truth: any round can be replayed through any future
version of the code. Never edit `urls.json` after the first round — the article
keys and all labels depend on its order.

Size: about 0.5 MB per page; 60 outlets × 15 articles ≈ 300 MB per round.

## How replay differs from production

Replay runs the same `extractArticle` and `evaluateChange` as the poller, but
around them it approximates:

| | Production | Replay |
|---|---|---|
| Furniture siblings | The feed's 20 most recently checked other articles, two latest versions each | The collection's other articles of the same outlet, in the two rounds compared |
| Versions | Every poll that sees a change stores a version | Only the two rounds compared; intermediate states are skipped |
| Feed policy | Per-feed settings (`ignoreTitleChanges`, site name) | Defaults |
| Fetching, redirects, re-check schedule, database, posting | Exercised | Not exercised |

So the corpus validates *what is judged an edit*. Polling, storage and posting
are covered by the unit tests and need a running stack (see the main README)
for anything end to end.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `needs two rounds; it has 0` | `CORPUS_DIR` not set, or wrong collection name. `ls $CORPUS_DIR`. |
| `needs two rounds; it has 1` | Run `corpus:collect -- <name>` again, later. |
| Screens of `Could not parse CSS stylesheet` | JSDOM noise on stderr. Append `2>/dev/null`. |
| Replay is slow | First run on a round extracts every page. Later runs use the cache. |
| A code change shows no effect | The change is in a file `extractor.ts` imports, so the cache is still used. `rm $CORPUS_DIR/<name>/rounds/*/.extracted-*.json` |
| An outlet shows `0/15` or `feed 403` | It refuses NewsDiff's User-Agent or needs JavaScript. Expected for some; see the collect report. |
| An outlet that worked now saves fewer pages | Articles were removed or moved behind a wall. Pairs missing in one round are skipped. |
| `--compare` reports nothing although the output changed | Only verdicts (shown/hidden) are compared, not line counts; and keys absent from the saved run are ignored. |
| Labels are ignored | The key's round names must match `--from`/`--to` exactly. |

## Rules

- **Never commit corpus pages** or paste long excerpts into issues: they are
  publishers' content. Short changed lines in tests are fine.
- **Collect politely**: the collector already limits itself to 6 outlets at a
  time with a pause between articles. Do not raise that, and do not collect
  more than a few rounds a day.
- **A real edit hidden is a bug**, never a known limit. When in doubt, show.
- **Do not tune to one outlet or one instance.** A rule must be explained by
  what the text *is* (a stamp, furniture), and hold across the corpus.
