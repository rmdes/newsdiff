import { diffWords } from 'diff';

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

const MONTH =
	'(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const UNIT = '(?:hrs?|hours?|mins?|minutes?|secs?|seconds?|days?|weeks?|months?)';
const ABBREV_UNIT = '(?:mo|s|m|h|d|w|y)';
const LABEL = '[•·\\-–—]?\\s{0,2}\\b(?:last\\s{1,2})?(?:updated|published|posted|modified)\\b\\s{0,2}:?\\s{0,2}';
const WEEKDAY = '(?:Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\\.?';
// A zone only counts right after a clock time, so a line opening with "Est" or "Et" is untouched.
const ZONE = '(?:GMT|UTC|E[SD]?T|C[SD]?T|M[SD]?T|P[SD]?T|CES?T|BST|IST|JST|KST|AE[SD]T)(?:[+-]\\d{1,2}(?::?\\d{2})?)?';

// One absolute date/time token, and a run of them ("27/03/2026 - 12:39 GMT+1",
// "March 27, 2026 at 3:10 PM").
const DATE_TOKEN =
	'\\b(?:' +
	[
		'\\d{4}-\\d{2}-\\d{2}',
		'\\d{1,2}/\\d{1,2}/\\d{2,4}',
		`\\d{1,2}:\\d{2}(?:\\s?[AaPp]\\.?[Mm]\\.?)?(?:\\s?${ZONE})?`,
		`(?:${WEEKDAY},?\\s{1,2})?${MONTH}\\s{1,2}\\d{1,2}(?:,?\\s{0,2}\\d{4})?`,
		`(?:${WEEKDAY},?\\s{1,2})?\\d{1,2}\\s{1,2}${MONTH}(?:\\s{1,2}\\d{4})?`
	].join('|') +
	')(?!\\w)';
const DATE_RUN = `${DATE_TOKEN}(?:[\\s,\\-–—•·|]{0,4}(?:(?:at|on)\\s{1,2})?${DATE_TOKEN})*`;

// Relative time: "8 HRS ago", "an hour ago", "3 min. ago", "5-min read",
// "2 hours and 5 mins ago". The ago/read suffix is REQUIRED — a bare
// "30 months" or "12 years old" is a real figure, not a timestamp.
const RELATIVE_TIME = new RegExp(
	`\\b(?:(?:\\d{1,4}|an?)\\s{0,2}-?\\s{0,2}${UNIT}\\b\\.?,?[\\s-]{1,3}(?:and\\s{1,2})?)+(?:ago|read)\\b`,
	'gi'
);

// "Updated"/"Published" etc. used as a timestamp LABEL: only when something
// time-shaped follows. The label (and a weekday) is swapped for a marker, never
// the rest of the sentence — so "Updated guidance says X" and "posted 5 videos"
// stay intact and edits after a stamp stay visible.
const LABEL_MARK = '\u0001';
const STAMP_LABEL = new RegExp(
	`${LABEL}(?:(?:on|at)\\s{1,2})?(?:${WEEKDAY},?\\s{1,2})?(?=` +
		[
			`(?:at\\s{1,2})?${DATE_TOKEN}`,
			`(?:\\d{1,4}|an?)\\s{0,2}-?\\s{0,2}${UNIT}\\b`,
			`\\d{1,4}\\s?${ABBREV_UNIT}\\s{1,2}(?:ago|old)\\b`,
			'today\\b',
			'yesterday\\b',
			'just\\s{1,2}now\\b',
			'moments\\s{1,2}ago\\b'
		].join('|') +
		')',
	'gi'
);

// A bare abbreviated stamp is only noise right after a label and at the end of
// its segment: "Updated 3h" yes, "posted 5m in profit" no.
const LABELED_ABBREV = new RegExp(`${LABEL}\\d{1,4}\\s?${ABBREV_UNIT}\\b(?=\\s{0,2}(?:$|[•·|]))`, 'gim');

// Absolute dates and clock times count as timestamps only where stamps live:
// right after a label, at the very start or end of a line, or between byline
// separators. Inside a sentence
// ("held on March 24 in Paris", "The deadline is March 24.") they are content.
const RELATIVE_DAY_AFTER_LABEL = new RegExp(`${LABEL_MARK}\\s{0,2}(?:today|yesterday)\\b,?`, 'gi');
const DATE_AFTER_LABEL = new RegExp(`${LABEL_MARK}\\s{0,2}(?:(?:at|on)\\s{1,2})?${DATE_RUN}`, 'gi');
const DATE_AT_LINE_START = new RegExp(`^[ \\t]*(?:[•·|\\-–—][ \\t]*)?${DATE_RUN}`, 'gim');
const DATE_AT_LINE_END = new RegExp(`[\\s,\\-–—•·|]{0,3}(?:\\b(?:at|on)\\s{1,2})?${DATE_RUN}[ \\t|•·]{0,4}$`, 'gim');
// …or fenced off by separators, as in a byline: "By Jane Doe | March 24, 2026 | …"
const DATE_BETWEEN_SEPARATORS = new RegExp(`[|•·] ?${DATE_RUN} ?(?=[|•·])`, 'gi');

// …or in a byline that runs on: "By Jane Doe on March 24, 2026 in Politics".
// Case-sensitive on purpose: a capitalised name must sit between "By" and the
// date, so "By March 24 the troops had left" stays content.
const DATE_IN_BYLINE = new RegExp(`^( ?By(?: [A-Z][\\w.'’-]*){1,5},?)(?: on)? ${DATE_RUN}`, 'gm');

// ponytail: position is a heuristic. A sentence that opens with a date, or a
// line that ends on one without closing punctuation, still reads as a stamp;
// so does an edit that only changes a relative "N days ago".
function stripTime(s: string): string {
	return s
		// Collapse runs of horizontal whitespace so the bounded quantifiers below hold.
		.replace(/[ \t]+/g, ' ')
		// A lone newline is a soft wrap from the source HTML, not a line edge;
		// the extractor separates blocks with a blank line.
		.replace(/(?<!\n)\n(?!\n)/g, ' ')
		.replace(LABELED_ABBREV, ' ')
		.replace(STAMP_LABEL, LABEL_MARK)
		.replace(RELATIVE_TIME, '')
		.replace(/\b(?:just now|moments ago)\b/gi, '')
		// Abbreviated relative times ("16m ago", "2h ago", "1d ago") — ago/old required
		.replace(/\b\d{1,4} ?(?:mo|s|m|h|d|w|y) (?:ago|old)\b/gi, '')
		// Engagement counters on a line of their own: "123 views", "1,204 comments".
		// Inline figures ("sold 1,000 shares") are real content.
		.replace(/^ ?\d[\d.,]{0,15} ?[km]? ?(?:views?|comments?|shares?|likes?|replies|reactions?) ?$/gim, '')
		.replace(RELATIVE_DAY_AFTER_LABEL, LABEL_MARK)
		.replace(DATE_AFTER_LABEL, ' ')
		.replace(DATE_IN_BYLINE, '$1')
		.replace(DATE_BETWEEN_SEPARATORS, '')
		.replace(DATE_AT_LINE_START, '')
		.replace(DATE_AT_LINE_END, '')
		.replaceAll(LABEL_MARK, ' ');
}

/** Normalize for change comparison: collapse whitespace AND strip timestamps. */
function normalizeForCompare(s: string): string {
	return normalizeWhitespace(stripTime(s));
}

/**
 * Determines if a diff is "boring" — not worth showing to users.
 * Boring diffs include: whitespace-only, timestamp/time-ago changes,
 * engagement counters, and tiny punctuation-only tweaks.
 */
export function isBoring(oldText: string, newText: string): boolean {
	// Whitespace-only changes
	if (normalizeWhitespace(oldText) === normalizeWhitespace(newText)) return true;

	// Equal once timestamps/relative-times/update-metadata are stripped
	if (normalizeForCompare(oldText) === normalizeForCompare(newText)) return true;

	// Very small punctuation-only changes in large text. Digits are deliberately
	// NOT noise here: "12 dead" -> "48 dead" is exactly what this app is for.
	const changes = diffWords(oldText, newText);
	const changedText = changes.filter((c) => c.added || c.removed).map((c) => c.value).join('');
	const totalLength = Math.max(oldText.length, newText.length);

	if (changedText.length <= 10 && totalLength > 200 && /^[\s.,;:!?/\-–—]+$/.test(changedText)) return true;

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
	const o = normalizeForCompare(oldText);
	const n = normalizeForCompare(newText);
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
	return o.slice(start, oEnd).trim().length === 0;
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
	const contentBoring =
		isBoring(oldContent, newContent) ||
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
