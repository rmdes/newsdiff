/**
 * Page furniture: text the extractor picks up that belongs to the site, not the
 * article — promo links, "latest news" lists, alert banners, related-video
 * lists. It changes on its own and would otherwise look like an edit.
 *
 * It is recognised by what it is, not by what it looks like: a line that the
 * same feed's OTHER articles also carry is not part of this article.
 */

/**
 * At least half of the feed's other articles, and at least three, must carry
 * the line. A rail or banner is on nearly every page; a paragraph that a few
 * related stories share — or a correction added to several — is not, and an
 * edit to it must stay visible.
 *
 * ponytail: on a day when half a feed is one story, a paragraph those stories
 * share word for word reads as furniture. Upgrade path: judge by where the line
 * sits in the page (link lists, asides) at extraction.
 */
const MIN_SHARE = 0.5;
export const MIN_ARTICLES = 3;

const normalizeLine = (line: string) => line.replace(/\s+/g, ' ').trim();

/**
 * Lines carried by enough of the given articles. Each article is passed as its
 * recent versions' texts and counts once, whichever version has the line — a
 * banner that just vanished from a sibling is still recognised.
 */
export function sharedLines(otherArticles: readonly (readonly string[])[]): Set<string> {
	if (otherArticles.length < MIN_ARTICLES) return new Set();
	const needed = Math.max(MIN_ARTICLES, Math.ceil(otherArticles.length * MIN_SHARE));

	const counts = new Map<string, number>();
	for (const versions of otherArticles) {
		const lines = new Set(versions.flatMap((text) => text.split('\n').map(normalizeLine)).filter((l) => l.length > 1));
		for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
	}
	return new Set([...counts].filter(([, count]) => count >= needed).map(([line]) => line));
}

/** Text with furniture lines removed, for comparison only — stored text is never rewritten. */
export function withoutFurniture(text: string, furniture: ReadonlySet<string> | undefined): string {
	if (!furniture || furniture.size === 0) return text;
	return text
		.split('\n')
		.filter((line) => !furniture.has(normalizeLine(line)))
		.join('\n');
}

