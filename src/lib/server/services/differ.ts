import { diffArrays, diffWords } from 'diff';
import { withoutFurniture } from './furniture-lines';
import { withMomentsForStamps } from './time-marks';
import { entriesMovedOut, type LiveEntry } from './live-entries';

export interface DiffResult {
	html: string;
	charsAdded: number;
	charsRemoved: number;
}

export interface DiffOptions {
	/** Live blog: relative timers tick on every entry. */
	ticking?: boolean;
}

type DiffBlock = { same: string[] } | { html: string };

// An empty paragraph (empty text, leading blank lines) is nothing to mark either.
const isLoneTimer = (paragraph: string): boolean => paragraph.trim() === '' || LONE_TIMER.test(paragraph.trim());
const MIN_SHARED_WORDS = 0.5;
// Chinese, Japanese, Thai, Lao, Khmer and Burmese put no spaces between
// words: a sentence is one "word" unless a segmenter finds the boundaries.
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORD_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'word' });

function wordsOf(text: string): ReadonlySet<string> {
	const lower = text.toLowerCase();
	if (!UNSPACED_SCRIPT.test(lower)) return new Set(lower.match(/[\p{L}\p{N}]+/gu) ?? []);
	return new Set(Array.from(WORD_SEGMENTER.segment(lower)).filter((part) => part.isWordLike).map((part) => part.segment));
}

/** True when two paragraphs share at least half their words: an edit of one another, not a replacement. */
function isRewriteOf(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
	if (left.size === 0 || right.size === 0) return false;
	let shared = 0;
	for (const word of left) if (right.has(word)) shared++;
	return (2 * shared) / (left.size + right.size) >= MIN_SHARED_WORDS;
}

const PARAGRAPH_BREAK = /\n{2,}/;
const WORD_DIFF_TIMEOUT_MS = 1500;

/**
 * The change as a reader should see it, line by line. A line that differs only
 * in its timestamp ("3h ago" -> "4h ago") is not a change: it is shown as it
 * reads now, unmarked. What did change is word-diffed hunk by hunk.
 */
function diffBlocks(oldText: string, newText: string, ticking: boolean): { blocks: DiffBlock[]; charsAdded: number; charsRemoved: number } {
	// Paragraphs are compared by what is left once a segment that is wholly a
	// stamp is taken out. A time inside a sentence stays: for display, "2 hours
	// ago" -> "5 minutes ago" in running text is marked.
	const keys = new Map<string, string>();
	const keyOf = (paragraph: string) => {
		let key = keys.get(paragraph);
		if (key === undefined) keys.set(paragraph, (key = normalizeWhitespace(stripTime(paragraph, ticking, false))));
		return key;
	};
	const oldParagraphs = oldText.split(PARAGRAPH_BREAK);
	const newParagraphs = newText.split(PARAGRAPH_BREAK);
	const parts = diffArrays(oldParagraphs.map(keyOf), newParagraphs.map(keyOf));
	const blocks: DiffBlock[] = [];
	const deadline = Date.now() + WORD_DIFF_TIMEOUT_MS;
	let charsAdded = 0;
	let charsRemoved = 0;
	let oldAt = 0;
	let newAt = 0;
	const take = (from: string[], at: number, count: number) => from.slice(at, at + count);

	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		if (!part.added && !part.removed) {
			blocks.push({ same: take(newParagraphs, newAt, part.count) });
			oldAt += part.count;
			newAt += part.count;
			continue;
		}
		// A removed run followed by an added run is one hunk.
		const next = parts[i + 1];
		const removedCount = part.removed ? part.count : 0;
		const addedCount = part.added ? part.count : part.removed && next?.added ? next.count : 0;
		if (part.removed && next?.added) i++;
		const removed = take(oldParagraphs, oldAt, removedCount);
		const added = take(newParagraphs, newAt, addedCount);
		oldAt += removedCount;
		newAt += addedCount;

		const mark = (tag: 'ins' | 'del', text: string) => {
			if (tag === 'ins') charsAdded += text.length;
			else charsRemoved += text.length;
			return `<${tag}>${escapeHtml(text)}</${tag}>`;
		};
		// Once the time for the whole diff is spent, a pair is shown as replaced wholesale.
		const wordDiff = (before: string, after: string) =>
			((deadline > Date.now()
				? diffWords(before, after, {
						timeout: deadline - Date.now(),
						...(UNSPACED_SCRIPT.test(before + after) ? { intlSegmenter: WORD_SEGMENTER } : {})
					})
				: undefined) ?? [
				{ value: before, removed: true, added: false },
				{ value: after, removed: false, added: true }
			])
				.filter((word) => word.value !== '')
				.map((word) => (word.added ? mark('ins', word.value) : word.removed ? mark('del', word.value) : escapeHtml(word.value)))
				.join('');
		// A paragraph that is nothing but a ticking timer ("42m ago", "Updated 3m
		// ago") is never a change by itself: a removed one is dropped, a new one
		// is shown unmarked. Anything less certain ("9.58", "100 m") is marked.
		const insert = (paragraph: string) => (isLoneTimer(paragraph) ? escapeHtml(paragraph) : mark('ins', paragraph));
		const addedWords = added.map(wordsOf);

		// Within the hunk, a rewritten paragraph is word-diffed against its
		// rewrite; unrelated paragraphs are shown as removed and added whole, not
		// woven into a sentence nobody wrote.
		const pieces: string[] = [];
		let at = 0;
		for (const paragraph of removed) {
			if (isLoneTimer(paragraph)) continue;
			const words = wordsOf(paragraph);
			const match = addedWords.findIndex((candidate, k) => k >= at && isRewriteOf(words, candidate));
			if (match < 0) {
				pieces.push(mark('del', paragraph));
				continue;
			}
			for (; at < match; at++) pieces.push(insert(added[at]));
			pieces.push(wordDiff(paragraph, added[at++]));
		}
		for (; at < added.length; at++) pieces.push(insert(added[at]));
		const html = pieces.filter(Boolean).join('\n\n');
		if (html) blocks.push({ html });
	}
	return { blocks, charsAdded, charsRemoved };
}

export function computeDiff(oldText: string, newText: string, options: DiffOptions = {}): DiffResult {
	const { blocks, charsAdded, charsRemoved } = diffBlocks(oldText, newText, options.ticking === true);
	const html = blocks.map((block) => ('same' in block ? escapeHtml(block.same.join('\n\n')) : block.html)).join('\n\n');
	return { html, charsAdded, charsRemoved };
}

const CONTEXT_PARAGRAPHS = 1;
const MIN_PARAGRAPHS_TO_FOLD = 3;

/**
 * The same diff for the diff page: long unchanged stretches are folded into a
 * <details>, keeping a paragraph of context on each side of a change, so a
 * one-word edit in a long article is not buried in the article.
 */
export function renderDiffView(oldText: string, newText: string, options: DiffOptions = {}): string {
	const { blocks } = diffBlocks(oldText, newText, options.ticking === true);
	const text = (paragraphs: string[]) => escapeHtml(paragraphs.join('\n\n'));
	return blocks
		.map((block, index) => {
			if (!('same' in block)) return block.html;
			const paragraphs = block.same;
			const keepBefore = index === 0 ? 0 : CONTEXT_PARAGRAPHS;
			const keepAfter = index === blocks.length - 1 ? 0 : CONTEXT_PARAGRAPHS;
			const folded = paragraphs.length - keepBefore - keepAfter;
			if (folded < MIN_PARAGRAPHS_TO_FOLD) return text(paragraphs);
			const to = paragraphs.length - keepAfter;
			return [
				text(paragraphs.slice(0, keepBefore)),
				`<details class="diff-fold"><summary>${folded} unchanged paragraphs</summary>${text(paragraphs.slice(keepBefore, to))}</details>`,
				text(paragraphs.slice(to))
			]
				.filter(Boolean)
				.join('\n\n');
		})
		.join('\n\n')
		// The fold is a block of its own: blank lines around it would double the gap.
		.replace(/\n\n(?=<details)/g, '')
		.replace(/(<\/details>)\n\n/g, '$1');
}

/**
 * A page with no article text (a photo gallery, a cartoon) can leave the
 * extractor holding nothing but the site's copyright footer. That is not an
 * article, and tracking it only records the footer's own churn.
 */
const MAX_FOOTER_LENGTH = 300;

export function isOnlyCopyrightFooter(content: string): boolean {
	// ponytail: only a text that opens with the notice; a short piece that merely credits a photo is kept.
	return content.length < MAX_FOOTER_LENGTH && /^\s*(©|\(c\)\s*\d{4}|copyright\s*(©|\(c\)|\d{4}))/i.test(content);
}

function normalizeWhitespace(s: string): string {
	return s.replace(/\s+/g, ' ').trim();
}

// ─── Timestamp noise ────────────────────────────────────────────────────────
//
// When in doubt, show. A change is hidden only when what changed is
// unmistakably a timestamp, and that is decided per SEGMENT: a line, or a part
// of a line fenced off by | • · (as in "By Jane Doe | Updated 3:10 PM").
// A segment is noise only when the WHOLE segment is a stamp:
//
//   Updated 3:10 PM EDT · Published March 24, 2026 · Last modified on Fri 27 Mar 2026 14.02 GMT
//   3 hours ago · Updated 4m · 5 min read · 12 comments
//
// Anything else is content and is compared untouched — "Election postponed to
// March 24", "Kickoff: 18:00", a schedule line that is just "18:00", a heading
// that is just "March 24", "freed 3 days ago" in a sentence. Text shape alone
// cannot tell those from stamps, so they are never guessed at.
// (newsdiffs did the same: it ignored only its separately parsed date line.)
//
// Pages detected as live blogs tick constantly, so there — and only there —
// bare tickers are stamps too: "6m", "2h", "LIVE", a line that is only a clock
// or an unlabelled "Sun 7 Jun 2026 18.45 CEST".
//
// A stamp glued to the article text on the same line ("Updated 15:10 Ukraine
// and Saudi Arabia agreed…") cannot be told from a real line, so it is shown.
//
// ponytail: English only, text-shape only. The upgrade path is structural:
// record which strings sat in <time> elements at extraction and trust those.

const MONTH =
	'(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const WEEKDAY = '(?:Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\\.?';
const ZONE = '(?:GMT|UTC|E[SD]?T|C[SD]?T|M[SD]?T|P[SD]?T|CES?T|BST|IST|JST|KST|AE[SD]T)(?:[+-]\\d{1,2}(?::?\\d{2})?)?';
const MERIDIEM = '[AaPp]\\.?[Mm]\\b\\.?';

const ISO_STAMP_SRC = '\\b\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2})?(?:\\.\\d{1,6})?(?:Z|[+-]\\d{2}:?\\d{2})?';
// A date that names its year. Stamps do; "March 24" in a schedule usually does not.
const DATED_SRC =
	'\\b(?:' +
	[
		'\\d{4}-\\d{2}-\\d{2}',
		'\\d{1,2}[/.]\\d{1,2}[/.]\\d{4}',
		`${MONTH}\\s{1,2}\\d{1,2}(?:st|nd|rd|th)?,?\\s{1,2}\\d{4}`,
		`\\d{1,2}(?:st|nd|rd|th)?\\s{1,2}${MONTH},?\\s{1,2}\\d{4}`
	].join('|') +
	')(?!\\w)';
const YEARLESS_SRC = `\\b(?:\\d{1,2}/\\d{1,2}/\\d{2}|${MONTH}\\s{1,2}\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th)?\\s{1,2}${MONTH})(?!\\w)`;
// "3:10", "3:10 PM", "15:10 CEST"; the dotted form ("18.45 CEST") only with a
// zone or am/pm, because a bare "3.50" is a number.
const CLOCK_SRC = `\\b\\d{1,2}(?::\\d{2}(?::\\d{2})?(?:\\s?${MERIDIEM})?(?:\\s?${ZONE}\\b)?|\\.\\d{2}(?:\\s?${MERIDIEM}|\\s?${ZONE}\\b))`;

// "3 hours ago", "an hour ago", "a few minutes ago", "less than a minute ago",
// "2 hours and 5 mins ago", "16m ago", "just now". Always with its "ago".
const AGO = new RegExp(
	'\\b(?:(?:about|over|less than|more than|almost)\\s)?' +
		'(?:(?:\\d{1,4}|an?|a few|few|several)\\s?(?:secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|weeks?|months?|years?)\\b\\.?,?\\s(?:and\\s)?)+ago\\b' +
		'|\\b\\d{1,4}\\s?(?:s|m|h|d|w|mo|y) ago\\b|\\b(?:just now|moments ago|seconds ago)\\b',
	'gi'
);
// The fast-ticking ones (seconds to hours) change between two polls, so they go
// wherever they stand. "freed 3 days ago" in a sentence is left alone.
const AGO_FAST = new RegExp(
	'\\b(?:(?:\\d{1,4}|an?|a few)\\s?(?:(?:secs?|mins?|hrs?)\\b\\.?|(?:seconds?|minutes?|hours?)\\b),?\\s(?:and\\s)?)+ago\\b' +
		'|\\b\\d{1,4}[smh] ago\\b|\\b(?:just now|moments ago)\\b',
	'gi'
);
const READ_TIME = /\b\d{1,3}[\s-]?min(?:ute)?s?\.?[\s-]read\b/gi;
const COUNTED = '(?:views?|comments?|likes?|replies|reactions?)';
const COUNTER = new RegExp(`^(?:\\d[\\d.,]{0,15} ?[km]? ?${COUNTED}|${COUNTED}:? ?\\(?\\d[\\d.,]{0,15} ?[km]?\\)?)$`, 'i');
const LABEL = /\b(?:updated|published|posted|modified)\b:?/gi;
const FILLER = new RegExp(`\\b(?:last|first|on|at|today|yesterday|${WEEKDAY})(?!\\w)`, 'gi');
const PUNCTUATION = /[\s,.;:()\-–—]+/g;
// Live blogs only.
const BARE_TICK = /\b\d{1,3} ?[smhd]\b/gi;
const BARE_CLOCK = /\b\d{1,2}[:.]\d{2}\b/g;
const LIVE_LABEL = /\bLIVE\b/g;
const LIVE_COUNTER = /^\d[\d.,]{0,15} ?[km]? ?shares?$/i;
// The newest entry of a live blog is stamped "now", its header "LIVE Updated now".
// Only these whole lines, as written: "now 45m" or "From now on" is text.
const LIVE_NOW = /^(?:(?:LIVE )?Updated )?now$/;
// A pinned entry: "From 47m ago". The whole line, and only with its "ago".
const LONE_TIMER = new RegExp(`^(?:(?:(?:LIVE )?Updated )?(?:${AGO_FAST.source})|(?:(?:LIVE )?Updated )?now)$`, 'i');
const LIVE_PINNED = new RegExp(`^From (?:${AGO.source})$`, 'i');

const flagging = (src: string) => new RegExp(src, 'gi');
const ISO_STAMP = flagging(ISO_STAMP_SRC);
const DATED = flagging(DATED_SRC);
const YEARLESS = flagging(YEARLESS_SRC);
const CLOCK = flagging(CLOCK_SRC);

const MAX_STAMP_LENGTH = 120;

/** True when the whole segment is a stamp (see the rule above). */
function isStampSegment(segment: string, ticking: boolean): boolean {
	const text = segment.trim();
	if (!text || text.length > MAX_STAMP_LENGTH) return false;
	if (COUNTER.test(text) || (ticking && (LIVE_COUNTER.test(text) || LIVE_NOW.test(text) || LIVE_PINNED.test(text)))) return true;

	const seen = { dated: false, clock: false, yearless: false, label: false, ago: false, tick: false };
	const drop = (key: keyof typeof seen) => () => ((seen[key] = true), ' ');
	const rest0 = text
		.replace(AGO, drop('ago'))
		.replace(READ_TIME, drop('ago'))
		.replace(ISO_STAMP, () => ((seen.dated = seen.clock = true), ' '))
		.replace(DATED, drop('dated'))
		.replace(CLOCK, drop('clock'))
		.replace(YEARLESS, drop('yearless'))
		.replace(LABEL, drop('label'));
	let rest = rest0;
	// Bare tickers ("3h", "18.45") need a label on an ordinary article: "Updated 3h".
	rest = rest.replace(BARE_CLOCK, drop('tick')).replace(BARE_TICK, drop('tick'));
	if (ticking) rest = rest.replace(LIVE_LABEL, () => ((seen.label = true), ' '));
	if (rest.replace(FILLER, ' ').replace(PUNCTUATION, '') !== '') return false;

	// Nothing but time material is left. It is a stamp when it says so: a label
	// or an "ago".
	const hasTime = seen.dated || seen.clock || seen.tick || seen.yearless;
	return seen.ago || (seen.label && hasTime) || (ticking && (seen.tick || seen.label || (seen.dated && seen.clock)));
}

// Labelled stamp lines in other languages: "Stand: 29.12.2026 • 12:46 Uhr",
// "Publié le 29/12/2026 à 06h45, mis à jour le 29/12/2026 à 14h36". Only a whole
// line, and only with a full date: "Stand: 25:24" is a score in a live ticker.
// ponytail: a word list, not a grammar. Add a label when the corpus shows one.
const INTL_LABEL =
	/(?<!\p{L})(?:stand|aktualisiert|veröffentlicht|publié|mis à jour|modifié|publicado|actualizado|modificado|pubblicato|aggiornato|atualizado|gepubliceerd|bijgewerkt|publicerad|uppdaterad)(?!\p{L})/giu;
const INTL_DATE = /(?<![\d.])\d{1,2}[/.]\d{1,2}[/.]\d{4}(?!\d)/g;
const INTL_CLOCK = /(?<![\d.:])\d{1,2}[:.h]\d{2}(?![\d.:])/g;
const INTL_FILLER =
	/(?<!\p{L})(?:le|la|à|a|las|el|il|alle|um|am|às|em|om|kl|y|e|et|und|uhr|horas?|ore|uur|h|gmt|utc|cet|cest|est|edt)(?!\p{L})/giu;

function isLabelledDateLine(line: string): boolean {
	if (line.length > MAX_STAMP_LENGTH || !/\d{4}/.test(line)) return false;
	let hasLabel = false;
	let hasDate = false;
	const rest = line
		.replace(INTL_LABEL, () => ((hasLabel = true), ' '))
		.replace(INTL_DATE, () => ((hasDate = true), ' '))
		.replace(INTL_CLOCK, ' ')
		.replace(INTL_FILLER, ' ')
		.replace(/[\s,.;:()\-–—|•·]+/g, '');
	return hasLabel && hasDate && rest === '';
}

function stripTime(s: string, ticking: boolean, inSentences = true): string {
	const text = s
		.replace(/[ \t]+/g, ' ')
		.split('\n')
		.map((line) =>
			(isLabelledDateLine(line) ? '' : line)
				.split(/[|•·]/)
				.filter((segment) => !isStampSegment(segment, ticking))
				.join('|')
		)
		.join('\n');
	return inSentences ? text.replace(ticking ? AGO : AGO_FAST, '') : text;
}

/** Normalize for change comparison: collapse whitespace AND strip timestamps. */
function normalizeForCompare(s: string, ticking = false): string {
	return normalizeWhitespace(stripTime(s, ticking));
}

/**
 * Determines if a diff is "boring" — not worth showing to users.
 * Boring diffs include: whitespace-only, timestamp/time-ago changes,
 * engagement counters, and tiny punctuation-only tweaks.
 */
export function isBoring(oldText: string, newText: string, options: { ticking?: boolean } = {}): boolean {
	const ticking = options.ticking === true;
	// Whitespace-only changes
	if (normalizeWhitespace(oldText) === normalizeWhitespace(newText)) return true;

	// Equal once timestamps/relative-times/update-metadata are stripped
	if (normalizeForCompare(oldText, ticking) === normalizeForCompare(newText, ticking)) return true;

	// Very small punctuation-only changes in large text. Digits are deliberately
	// NOT noise here: "12 dead" -> "48 dead" is exactly what this app is for.
	// Only commas, periods, semicolons, hyphens and dashes, and never beside a digit:
	// "1,000" -> "1.000", "-10" -> "10", "resigned." -> "resigned?" are edits.
	const changes = diffWords(oldText, newText);
	const totalLength = Math.max(oldText.length, newText.length);
	let changedLength = 0;
	const isCosmetic = changes.every((part, i) => {
		if (!part.added && !part.removed) return true;
		changedLength += part.value.length;
		const digitBefore = /\d\s*$/.test(changes[i - 1]?.value ?? '');
		const digitAfter = /^\s*\d/.test(changes[i + 1]?.value ?? '');
		return /^[\s.,;\-–—]+$/.test(part.value) && !digitBefore && !digitAfter;
	});

	if (isCosmetic && changedLength <= 10 && totalLength > 200) return true;

	return false;
}

/**
 * True when a live blog only GREW: every line already published is still
 * there, unchanged and in the same order, and whole new lines were added. An
 * entry is added in several places at once (its headline in the "key events"
 * list, its text in the body), so lines are compared, not positions. Timers
 * ticking on older entries are left out of the comparison.
 *
 * Words inserted into a published line are an edit, not growth.
 *
 * `movedOut` are the entries the page itself says left for an older page (see
 * services/live-entries). Without them, lines missing from the end read as
 * removed: the text has no mark between entries to tell the two apart.
 */
export function isPureAddition(oldText: string, newText: string, window: { movedOut: readonly LiveEntry[]; stayed: readonly LiveEntry[] } = { movedOut: [], stayed: [] }): boolean {
	// Only used for live blogs, which tick.
	const o = normalizeForCompare(oldText, true);
	const n = normalizeForCompare(newText, true);
	if (o.length === 0 || o === n) return true;

	const lines = (text: string) =>
		stripTime(text, true)
			.split('\n')
			.map(normalizeWhitespace)
			.filter((line) => line.replace(PUNCTUATION, '').replace(/\|/g, '') !== '');
	const oldLines = lines(oldText);
	const newLines = lines(newText);
	const asLine = (entry: LiveEntry) => lines(entry.text).join(' ');
	const movedOutFrom = window.movedOut.length ? startOfMovedOut(oldLines, asLine(window.movedOut[0]), window.stayed.map(asLine)) : -1;
	const matched = new Set<number>();
	let at = 0;
	let keptUntil = 0; // in the new page, just past the last line of what stayed
	const isGrowth = oldLines.every((line, index) => {
		const found = newLines.indexOf(line, at);
		// A live blog shows its latest entries only. From where the first entry
		// that moved to an older page begins, a missing line is not a removal.
		const isBelow = movedOutFrom >= 0 && index >= movedOutFrom;
		if (found < 0) return isBelow;
		// ...but what left the page is gone from it: a full line still there
		// means the entries below are still shown, and their lines were cut.
		if (isBelow && line.length >= ENTRY_ANCHOR_MIN_LENGTH) return false;
		matched.add(found);
		at = found + 1;
		if (!isBelow) keptUntil = at;
		return true;
	});
	// New entries arrive above those that stayed. New text below them, while
	// lines went missing, is an entry reworded in place.
	const hasNewBelow = movedOutFrom >= 0 && newLines.some((_, index) => index >= keptUntil && !matched.has(index));
	return isGrowth && !hasNewBelow;
}

const ENTRY_PROBE_LENGTH = 80;
const ENTRY_ANCHOR_MIN_LENGTH = 30;
const ENTRY_HEAD_LOOKBACK = 4;
const ENTRY_HEAD_MIN_LENGTH = 8;

/**
 * Where the first entry that moved out begins among the old page's lines, or
 * -1 when that cannot be established. It is established only when the entries
 * that stayed are found on the page above that point and none of their lines
 * below it: then what lies below belongs to entries that left.
 *
 * The entry's headline may also stand in a "key events" list near the top: its
 * last substantial line is found first, then the lines of the entry above it.
 */
function startOfMovedOut(pageLines: string[], entryText: string, stayedTexts: string[]): number {
	const isIn = (text: string, line: string) => text.includes(line.slice(0, ENTRY_PROBE_LENGTH));
	const isOfStayed = (line: string) => stayedTexts.some((text) => isIn(text, line));
	const isOfEntry = (line: string) => isIn(entryText, line) && !isOfStayed(line);
	const lastLineOf = (text: string) => pageLines.findLastIndex((line) => line.length >= ENTRY_ANCHOR_MIN_LENGTH && isIn(text, line));

	// A line the page holds again further down (a sign-off) may be the copy of
	// the entry above. One held again further up is a headline among the key events.
	const isRepeatedBelow = (index: number) => pageLines.indexOf(pageLines[index], index + 1) >= 0;
	let start = pageLines.findLastIndex((line) => line.length >= ENTRY_ANCHOR_MIN_LENGTH && isOfEntry(line));
	if (start < 0) return -1;
	while (start > 0 && isOfEntry(pageLines[start - 1]) && !isRepeatedBelow(start - 1)) start--;
	// A line the page adds inside the entry ("published at 13:02") stops the
	// walk short of the headline: the line the entry's text opens with is its start.
	for (let back = 1; back <= ENTRY_HEAD_LOOKBACK && start - back >= 0; back++) {
		const line = pageLines[start - back];
		if (isOfStayed(line) || isRepeatedBelow(start - back)) break;
		if (line.length >= ENTRY_HEAD_MIN_LENGTH && entryText.startsWith(line.slice(0, ENTRY_PROBE_LENGTH))) {
			start -= back;
			break;
		}
	}
	// What lies below must belong to nothing still shown. No line from there on
	// may be of an entry that stayed, and the entries that stayed must be found
	// above: all of those found, and at least half of them (an entry made of a
	// picture or an embed has no line to find). A page kept oldest first, or a
	// list that does not match the page, fails one of these.
	if (pageLines.slice(start).some(isOfStayed)) return -1;
	const found = stayedTexts.map(lastLineOf).filter((last) => last >= 0);
	const isAllAbove = found.every((last) => last < start) && found.length > 0 && found.length * 2 >= stayedTexts.length;
	return isAllAbove ? start : -1;
}

/**
 * Determines if a TITLE change is "boring" — identity/metadata noise rather than
 * a real headline edit, and therefore should not be shown or syndicated.
 *
 * Boring title changes include:
 *  - no real change (whitespace/case only)
 *  - the title being removed (titleless posts like notes/reposts -> empty)
 *  - the site/feed identity appearing on either side (renaming your site must not
 *    look like a headline edit on every article)
 *  - timestamp/date noise (delegated to isBoring)
 *
 * Real outlet headline edits (both sides non-empty, neither is the site identity)
 * are NOT boring — they are the whole point of the app.
 */
export function isBoringTitleChange(oldTitle: string, newTitle: string, siteName?: string): boolean {
	const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
	const oldN = norm(oldTitle);
	const newN = norm(newTitle);
	const siteN = norm(siteName);

	// No meaningful change.
	if (oldN === newN) return true;

	// Title removed — the post is genuinely titleless; not a headline edit.
	if (newN === '') return true;

	// Site/feed identity leaking into (or out of) the title field.
	if (siteN && (oldN === siteN || newN === siteN)) return true;

	// Timestamp / relative-time / date noise.
	return isBoring(oldTitle || '', newTitle || '');
}

/**
 * Per-feed noise policy. Extension point: add `boringTitlePatterns`,
 * `boringContentPatterns`, etc. here to let users define their own "boring"
 * elements per monitored site — evaluateChange() is the single place that
 * applies them, so the poller and WebSub handler stay in sync.
 */
export interface FeedPolicy {
	siteName?: string | null;
	/** When true, title changes on this feed are never treated as real edits. */
	ignoreTitleChanges?: boolean;
	/** When true (per-article), pure-append content changes are boring. */
	isLiveBlog?: boolean;
	/** Lines the feed's other articles also carry (see services/furniture). */
	furniture?: ReadonlySet<string>;
	/** What each version's own page marked as a time (see services/time-marks). */
	timeMarks?: { old: readonly string[] | null; new: readonly string[] | null };
	/** The entries each version's page declared, for a live blog (see services/live-entries). */
	liveEntries?: { old: readonly LiveEntry[] | null; new: readonly LiveEntry[] | null };
}

export interface ChangeEvaluation {
	titleChanged: boolean;
	contentChanged: boolean;
	diffHtml: string;
	charsAdded: number;
	charsRemoved: number;
	isBoring: boolean;
}

/**
 * Single source of truth for turning an old/new version into a diff record:
 * decides whether the title change is meaningful (vs identity/noise or opted
 * out per feed), builds the diff HTML, and computes whether the whole diff is
 * "boring" (and therefore must not be shown or syndicated).
 *
 * Both feed-poller and the WebSub push handler call this so their behavior
 * cannot drift.
 */
export function evaluateChange(
	oldTitle: string | null | undefined,
	oldContent: string,
	newTitle: string | null | undefined,
	newContent: string,
	policy: FeedPolicy = {}
): ChangeEvaluation {
	const oldT = oldTitle || '';
	const newT = newTitle || '';

	const titleRawChanged = oldT !== newT;
	const titleIsNoise =
		policy.ignoreTitleChanges === true || isBoringTitleChange(oldT, newT, policy.siteName ?? undefined);
	const titleChanged = titleRawChanged && !titleIsNoise;

	const contentChanged = oldContent !== newContent;

	const titleDiff = titleChanged
		? computeDiff(oldT, newT)
		: { html: '', charsAdded: 0, charsRemoved: 0 };
	const contentDiff = computeDiff(oldContent, newContent, { ticking: policy.isLiveBlog === true });

	const diffHtml = [
		titleChanged ? `<div class="diff-title">${titleDiff.html}</div>` : '',
		`<div class="diff-content">${contentDiff.html}</div>`
	]
		.filter(Boolean)
		.join('\n');

	// A diff is boring when its content change is noise (timestamps, or — for live
	// blogs — a pure append of new entries) AND its title change is absent/noise.
	// Page furniture is left out of the judgement, never out of the stored text.
	const oldOwn = withoutFurniture(oldContent, policy.furniture);
	const newOwn = withoutFurniture(newContent, policy.furniture);
	const options = { ticking: policy.isLiveBlog === true };
	const contentBoring =
		// Not an article on either side: only the site's footer was ever captured.
		(isOnlyCopyrightFooter(oldContent) && isOnlyCopyrightFooter(newContent)) ||
		isBoring(oldOwn, newOwn, options) ||
		// A stamp the page marks as a time is compared by its moment, not its
		// wording. Tried as well as the text rules, never instead of them.
		isBoring(withMomentsForStamps(oldOwn, policy.timeMarks?.old), withMomentsForStamps(newOwn, policy.timeMarks?.new), options) ||
		// On the full text: with a shared line filtered from one side only, an edit
		// to it would pass for an addition.
		(policy.isLiveBlog === true && isPureAddition(oldContent, newContent, entriesMovedOut(policy.liveEntries?.old, policy.liveEntries?.new)));
	const isBoringResult = contentBoring && !titleChanged;

	return {
		titleChanged,
		contentChanged,
		diffHtml,
		charsAdded: titleDiff.charsAdded + contentDiff.charsAdded,
		charsRemoved: titleDiff.charsRemoved + contentDiff.charsRemoved,
		isBoring: isBoringResult
	};
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}
