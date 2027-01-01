import { Worker, type Job } from 'bullmq';
import { getRedisConnection } from './connection';
import { db } from '../db';
import { feeds, articles, versions, diffs } from '../db/schema';
import { eq, desc } from 'drizzle-orm';
import { fetchAndParseFeed } from '../services/feed-parser';
import { extractArticle, computeHash, LIVE_BLOG_SNAPSHOT_MS } from '../services/extractor';
import { evaluateChange } from '../services/differ';
import { archiveUrl, isArchiveEnabled } from '../services/archive';
import { loadFurniture } from '../services/furniture';
import { isRepeatedChange } from '../services/repeat';
import { findArticlesDueForRecheck, QUIET_CATCH_UP_MS } from '../services/recheck';
import { subscribeToHub, needsHubSubscription, newHubSecret, HUB_RENEW_BEFORE_MS } from '../services/websub';

export interface FeedPollJobData {
	feedId: number;
	feedUrl: string;
}

const USER_AGENT = 'NewsDiff/0.1 (+https://github.com/newsdiff; RSS feed monitor)';
const MAX_CONSECUTIVE_ERRORS = 5;
const SYNDICATE_DELAY_MS = 3 * 60 * 1000;
const FETCH_TIMEOUT = 15000; // 15 seconds

async function fetchWithUA(url: string): Promise<Response> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT);

	try {
		return await fetch(url, {
			headers: {
				'User-Agent': USER_AGENT,
				'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
				'Accept-Language': 'en-US,en;q=0.5'
			},
			signal: controller.signal,
			redirect: 'follow'
		});
	} finally {
		clearTimeout(timeout);
	}
}

/**
 * Fetch one article, store a new version if its content changed, record the
 * diff and queue syndication. Shared by the poller and the WebSub push handler.
 * Resolves to true when a new version was stored.
 */
export async function processArticle(
	articleUrl: string,
	feed: typeof feeds.$inferSelect,
	options: { syndicate?: boolean; sameUrlOnly?: boolean; isReextraction?: boolean } = {}
): Promise<boolean> {
	const maySyndicate = options.syndicate ?? true;
	const response = await fetchWithUA(articleUrl);
	if (!response.ok) return false;

	// Limit response size to prevent OOM from huge pages
	const contentLength = Number(response.headers.get('content-length') || 0);
	if (contentLength > 10 * 1024 * 1024) return false;
	const html = await response.text();
	if (html.length > 10 * 1024 * 1024) return false;

	// Use the final URL after redirects (e.g., http:// -> https://)
	const finalUrl = response.url || articleUrl;

	// A re-checked article that now redirects (removed -> homepage, login or
	// consent page) must not turn the redirect target into a tracked article.
	if (options.sameUrlOnly && finalUrl !== articleUrl) return false;

	const extracted = await extractArticle(html, finalUrl);
	if (!extracted) return false;

	const contentHash = computeHash(extracted.content);

	// Find or create article record (upsert to handle concurrent inserts and redirected URLs)
	const [article] = await db
		.insert(articles)
		.values({ feedId: feed.id, url: finalUrl, isLiveBlog: extracted.isLiveBlog })
		.onConflictDoUpdate({
			target: articles.url,
			set: {
				lastCheckedAt: new Date(),
				...(extracted.isLiveBlog ? { isLiveBlog: true } : {})
			}
		})
		.returning();

	// Get latest version
	const [latestVersion] = await db
		.select()
		.from(versions)
		.where(eq(versions.articleId, article.id))
		.orderBy(desc(versions.versionNumber))
		.limit(1);

	// Update check metadata
	await db
		.update(articles)
		.set({
			lastCheckedAt: new Date(),
			lastFetchedAt: new Date(),
			checkCount: article.checkCount + 1
		})
		.where(eq(articles.id, article.id));

	if (latestVersion && latestVersion.contentHash === contentHash) {
		return false; // No change
	}

	// Live blogs change constantly by design — snapshot at most every 30 min.
	// A re-extraction is not the page changing, so it does not wait.
	if (
		!options.isReextraction &&
		extracted.isLiveBlog &&
		latestVersion &&
		Date.now() - latestVersion.createdAt.getTime() < LIVE_BLOG_SNAPSHOT_MS
	) {
		return false;
	}

	const versionNumber = latestVersion ? latestVersion.versionNumber + 1 : 1;

	const [newVersion] = await db
		.insert(versions)
		.values({
			articleId: article.id,
			title: extracted.title,
			byline: extracted.byline,
			contentText: extracted.content,
			contentHash,
			timeMarks: extracted.timeMarks,
			navLines: extracted.navLines,
			liveEntries: extracted.liveEntries.length ? extracted.liveEntries : null,
			versionNumber
		})
		.onConflictDoNothing({ target: [versions.articleId, versions.versionNumber] })
		.returning();

	// Lost a race: another concurrent poll of the same URL already inserted this
	// version number. It will (or already did) record the diff, so bail.
	if (!newVersion) return false;

	// Archive this version on the Wayback Machine (fire-and-forget, requires credentials)
	if (isArchiveEnabled() && !options.isReextraction) {
		archiveUrl(finalUrl).then(async (archived) => {
			if (archived) {
				await db.update(versions).set({ archiveUrl: archived }).where(eq(versions.id, newVersion.id));
			}
		}).catch(() => {});
	}

	// Compute diff if not first version
	if (latestVersion) {
		const change = evaluateChange(
			latestVersion.title,
			latestVersion.contentText,
			extracted.title,
			extracted.content,
			{
				siteName: feed.siteName,
				ignoreTitleChanges: feed.ignoreTitleChanges,
				isLiveBlog: extracted.isLiveBlog,
				timeMarks: { old: latestVersion.timeMarks, new: extracted.timeMarks },
				liveEntries: { old: latestVersion.liveEntries, new: extracted.liveEntries },
				// The version is already stored: a failed lookup must not lose the diff.
				furniture: await loadFurniture(feed.id, article.id, [...(latestVersion.navLines ?? []), ...extracted.navLines]).catch((err) => {
					console.warn(`Furniture lookup failed for ${finalUrl}: ${err.message || err}`);
					return new Set<string>();
				})
			}
		);

		// The same flip seen again is not news. A failed lookup shows the diff.
		const isRepeat = await isRepeatedChange(
			article.id,
			{ title: latestVersion.title, contentHash: latestVersion.contentHash },
			{ title: extracted.title, contentHash }
		).catch((err) => {
			console.warn(`Repeat lookup failed for ${finalUrl}: ${err.message || err}`);
			return false;
		});
		// After a change to the extractor (scripts/reextract.ts) the difference
		// comes from how the page is read, not from the newsroom: recorded, hidden.
		const isBoring = change.isBoring || isRepeat || options.isReextraction === true;

		const [newDiff] = await db
			.insert(diffs)
			.values({
				articleId: article.id,
				oldVersionId: latestVersion.id,
				newVersionId: newVersion.id,
				titleChanged: change.titleChanged,
				contentChanged: change.contentChanged,
				diffHtml: change.diffHtml,
				charsAdded: change.charsAdded,
				charsRemoved: change.charsRemoved,
				isBoring
			})
			.returning();

		await db
			.update(articles)
			.set({ lastChangedAt: new Date() })
			.where(eq(articles.id, article.id));

		// Queue syndication only if this feed broadcasts and the diff is interesting
		if (maySyndicate && feed.syndicate && !isBoring) {
			const { createQueues } = await import('./queues');
			const { syndicateQueue } = createQueues();
			await syndicateQueue.add(`syndicate-diff-${newDiff.id}`, { diffId: newDiff.id }, {
				// Let the rest of the feed be re-fetched first, so the syndicator's
				// furniture re-check sees the same banner on this article's siblings.
				delay: SYNDICATE_DELAY_MS,
				attempts: 3,
				backoff: { type: 'exponential', delay: 5000 },
				removeOnComplete: 100,
				removeOnFail: 500
			});
		}
	}
	return true;
}

/**
 * Re-check a few articles that have dropped out of the feed (see services/recheck).
 */
export async function recheckOffFeedArticles(feed: typeof feeds.$inferSelect) {
	const due = await findArticlesDueForRecheck(feed.id);

	for (const article of due) {
		// Measured from the last SUCCESSFUL fetch: a failed attempt must not make
		// an old edit look fresh. Never fetched (e.g. before this column existed) = quiet.
		const silentFor = article.lastFetchedAt ? Date.now() - article.lastFetchedAt.getTime() : Infinity;

		// Stamp first: a page that now 404s, redirects elsewhere or fails to
		// extract must not come back as "due" on every single poll.
		await db.update(articles).set({ lastCheckedAt: new Date() }).where(eq(articles.id, article.id));

		try {
			await processArticle(article.url, feed, { syndicate: silentFor <= QUIET_CATCH_UP_MS, sameUrlOnly: true });
		} catch (err: any) {
			console.error(`Failed to re-check article ${article.url}: ${err.message || err}`);
		}
	}
}

async function pollFeed(job: Job<FeedPollJobData>) {
	const { feedId, feedUrl } = job.data;

	// Check if feed is still active
	const [feed] = await db.select().from(feeds).where(eq(feeds.id, feedId)).limit(1);
	if (!feed || !feed.isActive) return;

	try {
		const { siteName, items, hubUrl } = await fetchAndParseFeed(feedUrl);

		// Feed fetch succeeded — reset error counter, store hub if discovered
		const feedUpdates: Record<string, any> = {
			siteName: siteName || feed.siteName,
			lastError: null,
			lastErrorAt: null,
			consecutiveErrors: 0,
			lastSuccessAt: new Date()
		};

		// WebSub: subscribe to a newly advertised hub, or renew a lease about to expire
		if (hubUrl && needsHubSubscription(feed, hubUrl)) {
			// A renewal keeps its secret, so pushes the hub signs before it has
			// processed the renewal still verify. Only a different hub gets a new one.
			const secret = hubUrl === feed.hubUrl && feed.hubSecret ? feed.hubSecret : newHubSecret();

			// Everything is stored BEFORE asking: hubs may confirm (and even push)
			// before the request returns. The provisional expiry is what the
			// confirmation callback checks for, and if the hub never confirms it
			// doubles as a retry throttle — one attempt per day.
			await db
				.update(feeds)
				.set({ hubUrl, hubSecret: secret, hubLeaseExpiry: new Date(Date.now() + 2 * HUB_RENEW_BEFORE_MS) })
				.where(eq(feeds.id, feedId));

			try {
				const origin = process.env.ORIGIN || process.env.BOT_ORIGIN || '';
				await subscribeToHub({ hubUrl, feedUrl, callbackUrl: `${origin}/api/websub/${feedId}`, secret });
				console.log(`WebSub: subscribed feed ${feedId} (${feed.name}) to hub ${hubUrl}`);
			} catch (err: any) {
				console.warn(`WebSub: failed to subscribe feed ${feedId}: ${err.message}`);
			}
		}

		await db.update(feeds).set(feedUpdates).where(eq(feeds.id, feedId));

		let articleErrors = 0;
		for (const item of items) {

			try {
				await processArticle(item.url, feed);
			} catch (err: any) {
				articleErrors++;
				console.error(`Failed to process article ${item.url}: ${err.message || err}`);
			}
		}

		// Its own failure domain: a re-check problem is not a feed failure and
		// must not count towards auto-disabling the feed.
		await recheckOffFeedArticles(feed).catch((err) => {
			console.error(`Feed "${feed.name}": re-check of off-feed articles failed: ${err.message || err}`);
		});

		if (articleErrors > 0) {
			console.log(`Feed ${feed.name}: ${items.length - articleErrors}/${items.length} articles processed (${articleErrors} failed)`);
		}
	} catch (err: any) {
		// Feed-level failure (couldn't fetch or parse the RSS feed itself)
		const errorMsg = err.message || String(err);
		const newErrorCount = (feed.consecutiveErrors || 0) + 1;

		console.error(`Feed "${feed.name}" poll failed (${newErrorCount}/${MAX_CONSECUTIVE_ERRORS}): ${errorMsg}`);

		const updates: Record<string, any> = {
			lastError: errorMsg.slice(0, 500),
			lastErrorAt: new Date(),
			consecutiveErrors: newErrorCount
		};

		// Auto-disable after MAX_CONSECUTIVE_ERRORS
		if (newErrorCount >= MAX_CONSECUTIVE_ERRORS) {
			updates.isActive = false;
			console.error(`Feed "${feed.name}" auto-disabled after ${MAX_CONSECUTIVE_ERRORS} consecutive failures`);

			// Remove the scheduler so it stops polling
			const { unscheduleFeed } = await import('./startup');
			await unscheduleFeed(feedId);
		}

		await db.update(feeds).set(updates).where(eq(feeds.id, feedId));
	}
}

export function createFeedPollerWorker() {
	const worker = new Worker<FeedPollJobData>('feed-poll', pollFeed, {
		connection: getRedisConnection(),
		concurrency: 2
	});

	worker.on('failed', (job, err) => {
		console.error(`Feed poll job ${job?.id} failed:`, err.message);
	});
	// Includes a failure to schedule the next poll, which is otherwise silent.
	worker.on('error', (err) => {
		console.error('Feed poll worker error:', err.message);
	});

	return worker;
}
