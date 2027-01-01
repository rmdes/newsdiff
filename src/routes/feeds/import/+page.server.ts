import type { Actions, PageServerLoad } from './$types';
import { fail } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { feeds, articles, versions } from '$lib/server/db/schema';
import { eq, desc } from 'drizzle-orm';
import { gunzipSync } from 'node:zlib';
import { extractArticle, computeHash } from '$lib/server/services/extractor';
import { fetchAndParseFeed } from '$lib/server/services/feed-parser';
import { parseSitemap, pageDate, groupPages, selectPages, type SitemapPage } from '$lib/server/services/sitemap';

/** Sitemaps read from one sitemap index; the rest are reported, not read. */
const MAX_CHILD_SITEMAPS = 50;
const MAX_SITEMAP_BYTES = 100 * 1024 * 1024;

/**
 * "First seen" of an imported page whose date is unknown. The off-feed re-check
 * only follows recent articles, and an import is a baseline, not news: such a
 * page is compared again only when a feed lists it.
 */
// ponytail: a date stands in for "imported, age unknown"; give it a column of
// its own if the interface ever shows when an article was first seen.
const UNDATED_IMPORT = new Date(0);

const USER_AGENT = 'NewsDiff/0.1 (+https://github.com/rmdes/newsdiff; sitemap importer)';

interface ImportStatus {
	running: boolean;
	total: number;
	processed: number;
	stored: number;
	skipped: number;
	failed: number;
	errors: string[];
}

// In-memory import status (survives across requests within the same process)
let importStatus: ImportStatus = {
	running: false, total: 0, processed: 0, stored: 0, skipped: 0, failed: 0, errors: []
};

export const load: PageServerLoad = async () => {
	const allFeeds = await db.select({ id: feeds.id, name: feeds.name }).from(feeds).orderBy(feeds.name);
	return { feeds: allFeeds, status: { ...importStatus } };
};

async function fetchSitemapText(url: string): Promise<string> {
	const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(30000) });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	// A .xml.gz file is compressed as a file, which fetch does not undo.
	return bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes, { maxOutputLength: MAX_SITEMAP_BYTES }).toString('utf8') : bytes.toString('utf8');
}

/** Every page of a sitemap, or of the sitemaps its index points to (one level). */
async function fetchSitemapPages(sitemapUrl: string): Promise<{ pages: SitemapPage[]; unreadSitemaps: number }> {
	const top = parseSitemap(await fetchSitemapText(sitemapUrl));
	const children = top.sitemaps.slice(0, MAX_CHILD_SITEMAPS);
	const pages = [...top.pages];
	let unreadSitemaps = top.sitemaps.length - children.length;
	for (const child of children) {
		try {
			pages.push(...parseSitemap(await fetchSitemapText(child)).pages);
		} catch (err: any) {
			// One broken sitemap must not hide the others: it is reported as not read.
			console.error(`Sitemap import: ${err.message}`);
			unreadSitemaps++;
		}
	}
	return { pages, unreadSitemaps };
}

/** The fields both steps share, validated. */
async function readRequest(formData: FormData) {
	const sitemapUrl = formData.get('sitemapUrl')?.toString().trim() ?? '';
	const feedId = Number(formData.get('feedId'));
	const sinceText = formData.get('since')?.toString().trim() ?? '';
	const values = { sitemapUrl, feedId, since: sinceText };

	if (!sitemapUrl) return { values, error: 'Sitemap URL is required' };
	if (!feedId) return { values, error: 'Select a feed to associate articles with' };
	if (!URL.canParse(sitemapUrl) || !/^https?:$/.test(new URL(sitemapUrl).protocol)) {
		return { values, error: 'Only HTTP/HTTPS URLs allowed' };
	}
	const since = sinceText ? new Date(`${sinceText}T00:00:00Z`) : null;
	if (since && Number.isNaN(since.getTime())) return { values, error: 'Invalid date' };

	const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, feedId) });
	if (!feed) return { values, error: 'Feed not found' };

	try {
		const sitemap = await fetchSitemapPages(sitemapUrl);
		if (sitemap.pages.length === 0) return { values, error: 'No URLs found in sitemap' };
		return { values, feed, since, ...sitemap };
	} catch (err: any) {
		return { values, error: `Failed to fetch sitemap: ${err.message}` };
	}
}

export const actions = {
	/** Step 1: read the sitemap and show what it holds. Nothing is imported. */
	preview: async ({ request }) => {
		const read = await readRequest(await request.formData());
		if ('error' in read) return fail(400, read);

		// The feed's own items show which addresses are articles on this site.
		const feedUrls = await fetchAndParseFeed(read.feed.url)
			.then((parsed) => parsed.items.map((item) => item.url))
			.catch(() => []);

		return {
			values: read.values,
			total: read.pages.length,
			unreadSitemaps: read.unreadSitemaps,
			groups: groupPages(read.pages, feedUrls, read.since)
		};
	},

	/** Step 2: import the pages of the kinds chosen in the preview. */
	import: async ({ request }) => {
		if (importStatus.running) {
			return fail(400, { error: 'Import already in progress. Check status below.' });
		}

		const formData = await request.formData();
		const read = await readRequest(formData);
		if ('error' in read) return fail(400, read);

		const shapes = formData.getAll('shape').map(String);
		const pages = selectPages(read.pages, shapes, read.since);
		if (pages.length === 0) return fail(400, { values: read.values, error: 'Choose at least one kind of page to import' });

		// Reading the sitemap takes a while: another import may have started since.
		if (importStatus.running) return fail(400, { error: 'Import already in progress. Check status below.' });

		const feedId = read.feed.id;
		importStatus = {
			running: true, total: pages.length,
			processed: 0, stored: 0, skipped: 0, failed: 0, errors: []
		};

		console.log(`Sitemap import: starting ${pages.length} URLs for feed ${read.feed.name}`);

		// Fire-and-forget background import
		(async () => {
			for (const page of pages) {
				try {
					const result = await importUrl(page.url, feedId, pageDate(page) ?? UNDATED_IMPORT);
					if (result === 'stored') importStatus.stored++;
					else if (result === 'skipped') importStatus.skipped++;
				} catch (err: any) {
					importStatus.failed++;
					if (importStatus.errors.length < 20) {
						importStatus.errors.push(`${page.url}: ${err.message}`);
					}
				}
				importStatus.processed++;

				if (importStatus.processed % 50 === 0) {
					console.log(`Sitemap import: ${importStatus.processed}/${importStatus.total} (${importStatus.stored} stored, ${importStatus.skipped} skipped, ${importStatus.failed} failed)`);
				}

				// Small delay to avoid hammering the target site
				await new Promise(r => setTimeout(r, 500));
			}

			importStatus.running = false;
			console.log(`Sitemap import complete: ${importStatus.stored} stored, ${importStatus.skipped} skipped, ${importStatus.failed} failed out of ${importStatus.total}`);
		})();

		return { success: true, message: `Import started: ${pages.length} pages queued. Refresh to see progress.` };
	}
} satisfies Actions;

/**
 * Import a single URL: fetch, extract, store as version 1. `seenAt` is the
 * page's own date, so that it is re-checked by its real age, not as news.
 * Returns 'stored' if new version created, 'skipped' if already exists.
 */
async function importUrl(url: string, feedId: number, seenAt: Date): Promise<'stored' | 'skipped'> {
	// Check if article already has versions
	const [existing] = await db
		.select()
		.from(articles)
		.where(eq(articles.url, url))
		.limit(1);

	if (existing) {
		const [existingVersion] = await db
			.select()
			.from(versions)
			.where(eq(versions.articleId, existing.id))
			.limit(1);

		if (existingVersion) return 'skipped'; // Already have a baseline
	}

	// Fetch the page
	const response = await fetch(url, {
		headers: {
			'User-Agent': USER_AGENT,
			'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
		},
		signal: AbortSignal.timeout(15000),
		redirect: 'follow'
	});

	if (!response.ok) throw new Error(`HTTP ${response.status}`);

	const contentLength = Number(response.headers.get('content-length') || 0);
	if (contentLength > 10 * 1024 * 1024) throw new Error('Response too large');

	const html = await response.text();
	const finalUrl = response.url || url;

	const extracted = await extractArticle(html, finalUrl);
	if (!extracted) throw new Error('Extraction failed');

	const contentHash = computeHash(extracted.content);

	// Upsert article
	const [article] = await db
		.insert(articles)
		// Stamped as checked: the page was fetched just now, so an import must not
		// flood the off-feed re-check queue ahead of articles that are really due.
		.values({ feedId, url: finalUrl, firstSeenAt: seenAt, lastCheckedAt: new Date(), lastFetchedAt: new Date() })
		.onConflictDoUpdate({ target: articles.url, set: { feedId } })
		.returning();

	// Check again after upsert (race condition safety)
	const [existingVersion] = await db
		.select()
		.from(versions)
		.where(eq(versions.articleId, article.id))
		.limit(1);

	if (existingVersion) return 'skipped';

	// Store version 1 — no diff, no syndication
	await db.insert(versions).values({
		articleId: article.id,
		title: extracted.title,
		byline: extracted.byline,
		contentText: extracted.content,
		contentHash,
		timeMarks: extracted.timeMarks,
		navLines: extracted.navLines,
		liveEntries: extracted.liveEntries.length ? extracted.liveEntries : null,
		versionNumber: 1
	});

	return 'stored';
}
