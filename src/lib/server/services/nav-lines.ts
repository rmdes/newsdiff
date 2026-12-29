/**
 * Nav lines: lines of the extracted text that, on the page itself, belong to a
 * rail — a run of at least three link cards side by side (headlines, with
 * their durations and show names). On their own they prove nothing;
 * services/furniture-lines accepts one as furniture only when other articles of
 * the feed carry it too.
 *
 * Never a link inside a paragraph or quote (a linked correction, a linked
 * sentence), nor an in-page anchor (a heading's permalink): that is article text.
 *
 * ponytail: an editorial list of three or more links (a sources list) has the
 * same shape as a rail. Editing an item is hidden only if two other articles of
 * the feed carry that exact line. Upgrade path: tell them apart by position in
 * the page (inside or after the article body).
 */

const MAX_LINE_LENGTH = 300;
const MAX_CARD_LENGTH = 400;
const MAX_NAV_LINES = 300;
const MIN_CARDS_IN_RAIL = 3;
/** How far above a card its rail may be: card > item wrapper > list. */
const RAIL_DEPTH = 3;

/** Spacing never decides a match: the extractor joins inline pieces with spaces, the DOM does not. */
const keyOf = (text: string) => text.replace(/\s+/g, '');

/** The text's lines that belong to a rail of link cards in the document. */
export function collectNavLines(document: Document, text: string): string[] {
	const lines = new Map<string, string>();
	for (const line of text.split('\n')) {
		const clean = line.replace(/\s+/g, ' ').trim();
		if (clean.length > 1 && clean.length <= MAX_LINE_LENGTH) lines.set(keyOf(clean), clean);
	}
	if (lines.size === 0) return [];

	// textContent of a big element is costly; ask once per element.
	const lengths = new Map<Element, number>();
	const lengthOf = (element: Element) => {
		if (!lengths.has(element)) lengths.set(element, keyOf(element.textContent ?? '').length);
		return lengths.get(element)!;
	};

	// The card of a link: the link, or its parent when the link is most of it (a title with its duration).
	const cards = new Set<Element>();
	for (const link of document.querySelectorAll('a[href]:not([href^="#"])')) {
		if (link.closest('p, blockquote')) continue;
		const linked = lengthOf(link);
		if (linked === 0 || linked > MAX_CARD_LENGTH) continue;
		const parent = link.parentElement;
		const around = parent ? lengthOf(parent) : Infinity;
		cards.add(parent && around <= MAX_CARD_LENGTH && linked * 2 >= around ? parent : link);
	}

	// A rail: an element with at least three cards a few levels below it.
	const cardsBelow = new Map<Element, number>();
	const ancestorsOf = (card: Element) => {
		const ancestors: Element[] = [];
		for (let up = card.parentElement; up && ancestors.length < RAIL_DEPTH; up = up.parentElement) ancestors.push(up);
		return ancestors;
	};
	for (const card of cards) for (const up of ancestorsOf(card)) cardsBelow.set(up, (cardsBelow.get(up) ?? 0) + 1);

	const found = new Set<string>();
	const consider = (element: Element) => {
		const line = lines.get(keyOf(element.textContent ?? ''));
		if (line) found.add(line);
	};
	for (const card of cards) {
		if (!ancestorsOf(card).some((up) => (cardsBelow.get(up) ?? 0) >= MIN_CARDS_IN_RAIL)) continue;
		consider(card);
		for (const part of card.querySelectorAll('*')) consider(part);
		if (found.size >= MAX_NAV_LINES) break;
	}
	return [...found];
}
