/**
 * Re-read tracked articles after a change to the extractor.
 *
 * A fix to the extractor changes the text of pages that did not change. Left
 * alone, every such page records an "edit" on its next fetch and posts it. This
 * script fetches the articles a feed still watches (those in the feed now, and
 * those first seen in the last days), and where the text now
 * differs from the stored version it records the new version with a hidden
 * diff. Nothing is posted.
 *
 * A real edit made since the last fetch is hidden along with it: pause the
 * feed, deploy, run this, resume, so that window is minutes.
 *
 * Dry run (default) lists what would change; pass --apply to write.
 *
 *   node --import tsx/esm scripts/reextract.ts --feed=3              # dry run
 *   node --import tsx/esm scripts/reextract.ts --feed=3 --apply
 *   node --import tsx/esm scripts/reextract.ts --feed=3 --days=90    # articles first seen in the last 90 days (default 31)
 */
import { and, desc, eq, gt, inArray, or } from 'drizzle-orm';
import { db } from '../src/lib/server/db/index';
import { articles, feeds, versions } from '../src/lib/server/db/schema';
import { computeHash, extractArticle } from '../src/lib/server/services/extractor';
import { fetchAndParseFeed } from '../src/lib/server/services/feed-parser';
import { processArticle } from '../src/lib/server/workers/feed-poller';

const PAUSE_MS = 500;
const apply = process.argv.includes('--apply');
const unknownArg = process.argv.slice(2).find((a) => a !== '--apply' && !/^--(feed|days)=\d+$/.test(a));
if (unknownArg) throw new Error(`Unknown argument ${unknownArg} (use --feed=N, --days=N, --apply)`);
const numberArg = (name: string) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]);
const feedId = numberArg('feed');
const days = numberArg('days') || 31;
if (!feedId) throw new Error('--feed=N is required');

async function main() {
	const [feed] = await db.select().from(feeds).where(eq(feeds.id, feedId)).limit(1);
	if (!feed) throw new Error(`No feed ${feedId}`);
	if (apply && feed.isActive) throw new Error(`Feed ${feedId} is active: pause it first, or the poller records these as edits`);

	const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
	// The poller fetches every item of the feed, whatever its age, and an item
	// may belong to another feed that saw it first.
	const inFeed = (await fetchAndParseFeed(feed.url)).items.map((item) => item.url).filter(Boolean);
	const watched = await db
		.select()
		.from(articles)
		.where(or(and(eq(articles.feedId, feedId), gt(articles.firstSeenAt, since)), inFeed.length > 0 ? inArray(articles.url, inFeed) : undefined));
	let changed = 0;
	let recorded = 0;
	let failed = 0;

	for (const article of watched) {
		try {
			const response = await fetch(article.url, { headers: { 'User-Agent': 'NewsDiff/0.1 (re-extraction)' }, signal: AbortSignal.timeout(15000) });
			const extracted = response.ok && response.url === article.url ? await extractArticle(await response.text(), article.url) : null;
			const [latest] = await db.select().from(versions).where(eq(versions.articleId, article.id)).orderBy(desc(versions.versionNumber)).limit(1);
			if (!extracted || !latest) failed++;
			else if (computeHash(extracted.content) !== latest.contentHash) {
				changed++;
				console.log(`  ${article.url}  ${latest.contentText.length} -> ${extracted.content.length} chars`);
				if (apply) {
					if (await processArticle(article.url, feed, { syndicate: false, sameUrlOnly: true, isReextraction: true })) recorded++;
					else console.error('    NOT recorded: the page could not be read a second time');
				}
			}
		} catch (err) {
			failed++;
			console.error(`  ${article.url}: ${err instanceof Error ? err.message : err}`);
		}
		await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
	}

	console.log(`Checked ${watched.length} articles of "${feed.name}": ${changed} differ, ${failed} could not be read.`);
	console.log(apply ? `Recorded ${recorded} of ${changed} as hidden diffs.` : 'Dry run: nothing written. Pass --apply to record them as hidden diffs.');
	if (apply && recorded < changed) console.log('Run again before resuming the feed: what was not recorded would be posted as an edit.');
	process.exit(0);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
