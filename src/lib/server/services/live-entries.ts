/**
 * The entries a live blog says it is showing.
 *
 * A live-blog page declares its entries in its own metadata (schema.org
 * LiveBlogPosting.liveBlogUpdate). Across outlets that list is good for one
 * thing: which entries are on the page, in page order. Its bodies are often cut
 * short and its dates are sometimes the blog's, so edits are still found in the
 * page text. The list only tells entries that moved to an older page apart
 * from text that was deleted.
 */

export interface LiveEntry {
	/** What names the entry on its page: its address or id, else its date and headline. */
	key: string;
	/** Headline and start of the body, to find the entry in the page text. */
	text: string;
}

const MAX_ENTRIES = 300;
const ENTRY_TEXT_LENGTH = 600;
const LD_JSON = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** Some outlets escape the text inside their metadata a second time. */
const decodeEntities = (text: string) =>
	text
		.replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
		.replace(/&([a-z]+);/g, (whole, name: string) => ENTITIES[name] ?? whole);

const asText = (value: unknown) => (typeof value === 'string' ? decodeEntities(value).replace(/\s+/g, ' ').trim() : '');

/** Every liveBlogUpdate list in a parsed JSON-LD value, wherever it sits. */
function updatesIn(value: unknown, depth = 0): unknown[] {
	if (!value || typeof value !== 'object' || depth > 6) return [];
	if (Array.isArray(value)) return value.flatMap((item) => updatesIn(item, depth + 1));
	const record = value as Record<string, unknown>;
	const own = record.liveBlogUpdate ? [record.liveBlogUpdate].flat() : [];
	// An entry does not hold a live blog of its own: no need to look inside the list.
	const nested = Object.entries(record).flatMap(([name, child]) => (name === 'liveBlogUpdate' ? [] : updatesIn(child, depth + 1)));
	return [...own, ...nested];
}

/** The entries the page declares, in the order it declares them. Empty when it declares none. */
export function liveEntriesOf(html: string): LiveEntry[] {
	const updates: Record<string, unknown>[] = [];
	for (const [, json] of html.matchAll(LD_JSON)) {
		if (!json.includes('liveBlogUpdate')) continue;
		try {
			updates.push(...updatesIn(JSON.parse(json)).filter((update): update is Record<string, unknown> => !!update && typeof update === 'object'));
		} catch {
			// Metadata that does not parse tells nothing; the page text still does.
		}
	}

	const entries = updates.slice(0, MAX_ENTRIES).map((update) => ({
		id: asText(update.url) || asText(update['@id']),
		fallback: `${asText(update.datePublished)}|${asText(update.headline)}`,
		text: `${asText(update.headline)} ${asText(update.articleBody)}`.trim().slice(0, ENTRY_TEXT_LENGTH)
	}));
	// An address shared by every entry (the blog's own) names none of them.
	const hasOwnIds = entries.every((entry) => entry.id) && new Set(entries.map((entry) => entry.id)).size === entries.length;
	const keyed = entries.map((entry) => ({ key: hasOwnIds ? entry.id : entry.fallback, text: entry.text }));
	// Keys that still collide cannot say which entry left: better no list than a wrong one.
	return new Set(keyed.map((entry) => entry.key)).size === keyed.length ? keyed : [];
}

/**
 * The entries of the old page that moved to an older page: gone from the new
 * list, all of them after (older than) every entry still shown, while new
 * entries arrived. Empty when the lists do not show exactly that.
 */
export function entriesMovedOut(oldEntries: readonly LiveEntry[] | null | undefined, newEntries: readonly LiveEntry[] | null | undefined): LiveEntry[] {
	if (!oldEntries?.length || !newEntries?.length) return [];
	const shown = new Set(newEntries.map((entry) => entry.key));
	const known = new Set(oldEntries.map((entry) => entry.key));
	const firstGone = oldEntries.findIndex((entry) => !shown.has(entry.key));
	if (firstGone <= 0) return []; // nothing left the page, or nothing of it stayed
	const gone = oldEntries.slice(firstGone);
	if (gone.some((entry) => shown.has(entry.key))) return []; // removed from the middle: not the window
	if (!newEntries.some((entry) => !known.has(entry.key))) return []; // the page did not grow
	return gone;
}
