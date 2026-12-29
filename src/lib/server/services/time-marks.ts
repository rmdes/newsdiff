import { JSDOM } from 'jsdom';

/**
 * Time marks: what a page wraps in <time datetime="…"> — "Vor 7 Minuten",
 * "idag 12:59", "Updated 2 Hours Ago". The text ticks; the moment it names
 * (the datetime attribute) does not.
 *
 * So a stamp is noise only when its MOMENT is unchanged. For comparison, a
 * line that is wholly a marked stamp is replaced by a token naming its moment:
 * "7 minutes ago" and "38 minutes ago" for the same moment become equal, while
 * a corrected date, a moved kickoff, or a stamp line added or removed still
 * differ. Works in any language, and a date inside a sentence is never touched.
 *
 * This trusts the page's own datetime, to the minute. A page that changes what
 * a <time> element says while leaving a full, stale datetime on it would have
 * that edit hidden; a datetime without a clock time is not trusted at all.
 *
 * ponytail: "Updated 12:36" -> "Updated 14:10" is a new moment, so marks do not
 * hide it (the text rules in differ.ts may). Upgrade path: accept a moment that
 * equals the page's declared dateModified.
 */

const MAX_MARK_LENGTH = 120;
const MAX_MARKS = 200;
/** Parsing a huge page a second time is not worth a stamp. */
const MAX_HTML_LENGTH = 3_000_000;
const SEPARATORS = /[|•·]/;
const FIELD = '\t';

/** Case and spacing never decide a match; punctuation does ("3:31" is not "331"). */
const keyOf = (text: string) => text.toLowerCase().replace(/\s+/g, '');

/** A date AND a clock time: "2026-03-24" alone cannot tell 18:00 from 20:00. */
const FULL_TIMESTAMP = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/;
const BLOCK_CONTENT = 'p, div, li, h1, h2, h3, h4, h5, h6, blockquote';

/** One spelling per moment, so "2026-12-29T10:00Z" and "…T11:00+01:00" agree. Null when not a full timestamp. */
function momentOf(datetime: string): string | null {
	if (!FULL_TIMESTAMP.test(datetime)) return null;
	const parsed = Date.parse(datetime);
	return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/**
 * Marks of a page, each stored as "<moment>\t<text>": the text of every
 * <time> element with a full timestamp, and of its parts that hold a digit when
 * it is built from several. Only <time>: <ins>/<del> also take a datetime, and
 * their text is content — as is a <time> that wraps paragraphs.
 */
export function collectTimeMarks(html: string): string[] {
	if (html.length > MAX_HTML_LENGTH || !/<time\s[^>]*datetime=/i.test(html)) return [];
	let dom;
	try {
		dom = new JSDOM(html);
	} catch {
		return [];
	}
	const marks = timeMarksOf(dom.window.document);
	dom.window.close(); // a parsed page is large; do not wait for the collector
	return marks;
}

/** As collectTimeMarks, for a page that is already parsed. */
export function timeMarksOf(document: Document): string[] {

	const marks = new Set<string>();
	for (const element of document.querySelectorAll('time[datetime]')) {
		const datetime = (element.getAttribute('datetime') ?? '').trim();
		const whole = (element.textContent ?? '').replace(/\s+/g, ' ').trim();
		const moment = momentOf(datetime);
		if (!moment || !whole || whole.length > MAX_MARK_LENGTH || element.querySelector(BLOCK_CONTENT)) continue;

		const walker = document.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
		const parts: string[] = [];
		for (let node = walker.nextNode(); node; node = walker.nextNode()) parts.push(node.textContent ?? '');
		marks.add(moment + FIELD + whole);
		for (const part of parts.flatMap((text) => text.split(SEPARATORS))) {
			const clean = part.replace(/\s+/g, ' ').trim();
			if (clean.length > 1 && /\p{N}/u.test(clean)) marks.add(moment + FIELD + clean);
		}
		if (marks.size >= MAX_MARKS) break;
	}
	return [...marks];
}

/**
 * A word that stands for a moment. Letters only: the text rules in differ.ts
 * strip dates and clock times, and must not be able to make two moments equal.
 * Lossless, because a moment is always a fixed-width ISO string.
 */
const tokenFor = (moment: string) =>
	`⟦moment${moment.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)]).replace(/[^a-zA-Z]/g, '')}⟧`;

/** text key -> moment, leaving out any text the page uses for two different moments. */
function momentsByText(marks: readonly string[]): Map<string, string> {
	const moments = new Map<string, string | null>();
	for (const mark of marks) {
		const cut = mark.indexOf(FIELD);
		if (cut < 1) continue;
		const moment = mark.slice(0, cut);
		const key = keyOf(mark.slice(cut + 1));
		moments.set(key, moments.has(key) && moments.get(key) !== moment ? null : moment);
	}
	return new Map([...moments].filter((entry): entry is [string, string] => entry[1] !== null));
}

/**
 * The text with each line (or `|`-separated segment) that is wholly a marked
 * stamp replaced by a token for its moment. For comparison only; `marks` must
 * be the marks of the same page the text came from.
 */
export function withMomentsForStamps(text: string, marks: readonly string[] | null | undefined): string {
	if (!marks || marks.length === 0) return text;
	const moments = momentsByText(marks);
	if (moments.size === 0) return text;
	const token = (piece: string) => {
		const moment = moments.get(keyOf(piece));
		return moment === undefined ? piece : tokenFor(moment);
	};

	return text
		.split('\n')
		.map((line) => (line.length > MAX_MARK_LENGTH * 2 ? line : line.split(/([|•·])/).map(token).join('')))
		.join('\n');
}
