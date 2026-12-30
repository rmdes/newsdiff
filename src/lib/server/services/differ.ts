import { diffWords } from 'diff';
import { withoutFurniture } from './furniture-lines';
import { withMomentsForStamps } from './time-marks';

export interface DiffResult {
	html: string;
	charsAdded: number;
	charsRemoved: number;
}

export function computeDiff(oldText: string, newText: string): DiffResult {
	const changes = diffWords(oldText, newText);
	let charsAdded = 0;
	let charsRemoved = 0;

	const html = changes
		.map((part) => {
			const escaped = escapeHtml(part.value);
			if (part.added) {
				charsAdded += part.value.length;
				return `<ins>${escaped}</ins>`;
			}
			if (part.removed) {
				charsRemoved += part.value.length;
				return `<del>${escaped}</del>`;
			}
			return escaped;
		})
		.join('');

	return { html, charsAdded, charsRemoved };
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
	if (COUNTER.test(text) || (ticking && (LIVE_COUNTER.test(text) || LIVE_NOW.test(text)))) return true;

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

function stripTime(s: string, ticking: boolean): string {
	return s
		.replace(/[ \t]+/g, ' ')
		.split('\n')
		.map((line) =>
			(isLabelledDateLine(line) ? '' : line)
				.split(/[|•·]/)
				.filter((segment) => !isStampSegment(segment, ticking))
				.join('|')
		)
		.join('\n')
		.replace(ticking ? AGO : AGO_FAST, '');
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
 * True when newText only ADDS to oldText — every previously-published character
 * is still present, with new text inserted (prepend or append). Comparison runs
 * on time-stripped/normalized text so ticking relative timers on older entries
 * (common in live blogs) don't defeat detection. An edit or deletion of existing
 * text returns false.
 */
export function isPureAddition(oldText: string, newText: string): boolean {
	// Only used for live blogs, which tick.
	const o = normalizeForCompare(oldText, true);
	const n = normalizeForCompare(newText, true);
	if (o.length === 0 || o === n) return true;

	let start = 0;
	while (start < o.length && start < n.length && o[start] === n[start]) start++;

	let oEnd = o.length;
	let nEnd = n.length;
	while (oEnd > start && nEnd > start && o[oEnd - 1] === n[nEnd - 1]) {
		oEnd--;
		nEnd--;
	}

	// If nothing of OLD remains between the shared prefix and suffix, only new
	// text was inserted — a pure addition.
	if (o.slice(start, oEnd).trim().length === 0) return true;

	// A live blog adds one entry in several places at once (its headline in the
	// "key events" list, its text in the body). Still a pure addition when every
	// published line is there, unchanged and in the same order.
	const lines = (text: string) =>
		stripTime(text, true)
			.split('\n')
			.map(normalizeWhitespace)
			.filter((line) => line.replace(PUNCTUATION, '').replace(/\|/g, '') !== '');
	const newLines = lines(newText);
	let at = 0;
	return lines(oldText).every((line) => {
		at = newLines.indexOf(line, at) + 1;
		return at > 0;
	});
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
	const contentDiff = computeDiff(oldContent, newContent);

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
		isBoring(oldOwn, newOwn, options) ||
		// A stamp the page marks as a time is compared by its moment, not its
		// wording. Tried as well as the text rules, never instead of them.
		isBoring(withMomentsForStamps(oldOwn, policy.timeMarks?.old), withMomentsForStamps(newOwn, policy.timeMarks?.new), options) ||
		// On the full text: with a shared line filtered from one side only, an edit
		// to it would pass for an addition.
		(policy.isLiveBlog === true && isPureAddition(oldContent, newContent));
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
