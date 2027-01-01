/**
 * Reading a sitemap for the import page.
 *
 * A sitemap lists every page of a site, not only its articles, and nothing in
 * it says which is which. Nothing here guesses either: pages are sorted by the
 * shape of their address and counted, and the person importing chooses.
 */

export interface SitemapPage {
	url: string;
	lastmod?: string;
}

export interface PageGroup {
	shape: string;
	count: number;
	/** How many of the pages have a known date. */
	dated: number;
	examples: string[];
	/** The feed itself lists pages of this shape: a sensible default choice. */
	isInFeed: boolean;
}

const EXAMPLES_PER_GROUP = 2;

const unescapeXml = (text: string) =>
	text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]!);

/** The pages a sitemap lists, and the sitemaps a sitemap index points to. */
export function parseSitemap(xml: string): { pages: SitemapPage[]; sitemaps: string[] } {
	const entries = (tag: string) =>
		Array.from(xml.matchAll(new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, 'gi')), ([entry]) => ({
			url: unescapeXml((/<loc>\s*([\s\S]*?)\s*<\/loc>/i.exec(entry)?.[1] ?? '').replace(/^<!\[CDATA\[\s*|\s*\]\]>$/g, '')),
			lastmod: /<lastmod>\s*([\s\S]*?)\s*<\/lastmod>/i.exec(entry)?.[1]
		})).filter((entry) => /^https?:\/\//.test(entry.url));

	return {
		pages: entries('url').map(({ url, lastmod }) => (lastmod ? { url, lastmod } : { url })),
		sitemaps: entries('sitemap').map((entry) => entry.url)
	};
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When a page was published, as far as the sitemap tells: a /YYYY/MM/ or
 * /YYYY/MM/DD/ date in the address, else the sitemap's own date. The address
 * comes first because many sites stamp every page with the time of the last
 * build, which would make a ten-year-old article look new.
 */
export function pageDate(page: SitemapPage, now: Date = new Date()): Date | null {
	const inAddress = /\/((?:19|20)\d{2})\/(\d{2})(?:\/(\d{2}))?(?=\/)/.exec(page.url);
	const text = inAddress ? `${inAddress[1]}-${inAddress[2]}-${inAddress[3] ?? '01'}T00:00:00Z` : page.lastmod;
	if (!text) return null;
	const date = new Date(text);
	// A day of slack: a date without a time can be "tomorrow" in UTC.
	return Number.isNaN(date.getTime()) || date.getTime() > now.getTime() + DAY_MS ? null : date;
}

/**
 * The address with what differs from page to page taken out: the last part
 * becomes *, numbers before it become N. "/notes/2026/12/31/d0966/" and every other note
 * give "/notes/N/N/N/*".
 */
// ponytail: section names stay as written, so a site with many sections gives
// many groups. Collapse the first segment too if that proves unreadable.
export function addressShape(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return '?';
	}
	const segments = parsed.pathname.split('/').filter(Boolean);
	const shaped = segments.map((segment, index) => (index === segments.length - 1 ? '*' : /^\d+$/.test(segment) ? 'N' : segment));
	const query = Array.from(new Set(parsed.searchParams.keys())).sort().join('&');
	return '/' + shaped.join('/') + (query ? '?' + query : '');
}

/** With a date limit, only pages known to be that recent pass: an undated page cannot be told. */
function isRecentEnough(page: SitemapPage, since: Date | null, now: Date): boolean {
	if (!since) return true;
	const date = pageDate(page, now);
	return date !== null && date >= since;
}

export function groupPages(pages: SitemapPage[], feedUrls: string[], since: Date | null, now: Date = new Date()): PageGroup[] {
	const inFeed = new Set(feedUrls.map(addressShape));
	const groups = new Map<string, PageGroup>();
	for (const page of pages) {
		if (!isRecentEnough(page, since, now)) continue;
		const shape = addressShape(page.url);
		const group = groups.get(shape) ?? { shape, count: 0, dated: 0, examples: [], isInFeed: inFeed.has(shape) };
		groups.set(shape, {
			...group,
			count: group.count + 1,
			dated: group.dated + (pageDate(page, now) ? 1 : 0),
			examples: group.examples.length < EXAMPLES_PER_GROUP ? [...group.examples, page.url] : group.examples
		});
	}
	return Array.from(groups.values()).sort((a, b) => b.count - a.count);
}

export function selectPages(pages: SitemapPage[], shapes: string[], since: Date | null, now: Date = new Date()): SitemapPage[] {
	const chosen = new Set(shapes);
	return pages.filter((page) => chosen.has(addressShape(page.url)) && isRecentEnough(page, since, now));
}
