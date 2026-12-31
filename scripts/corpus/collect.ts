/**
 * Fetch one round of article pages for a corpus collection.
 *
 *   npm run corpus:collect                     # collection "default"
 *   npm run corpus:collect -- breaking --per-outlet=20
 *
 * The first run of a collection picks the newest articles of every feed in
 * feeds.json and remembers them; every later run re-fetches those same
 * articles as a new round. Two rounds of the same article are what
 * corpus:replay compares. See scripts/corpus/README.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFeedItems } from '../../src/lib/server/services/feed-parser';
import feeds from './feeds.json';
import { collectionDir, parseArgs, readJson, type UrlMap } from './shared';

// Same identity and limits as the feed poller, so the corpus is what NewsDiff really gets served.
const USER_AGENT = 'NewsDiff/0.1 (+https://github.com/newsdiff; RSS feed monitor)';
const FETCH_TIMEOUT_MS = 20_000;
const PARALLEL_OUTLETS = 6;
const PAUSE_BETWEEN_ARTICLES_MS = 800;
const MIN_PAGE_BYTES = 2000;

const { positional, flags } = parseArgs(process.argv.slice(2));
const collection = positional[0] || 'default';
const perOutlet = Number(flags['per-outlet'] || 15);

async function get(url: string): Promise<{ ok: boolean; status: number; text: string }> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
	try {
		const response = await fetch(url, {
			headers: {
				'User-Agent': USER_AGENT,
				Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
				'Accept-Language': 'en-US,en;q=0.5'
			},
			signal: controller.signal,
			redirect: 'follow'
		});
		return { ok: response.ok, status: response.status, text: response.ok ? await response.text() : '' };
	} catch {
		return { ok: false, status: 0, text: '' };
	} finally {
		clearTimeout(timer);
	}
}

async function main() {
	const dir = collectionDir(collection);
	const urlsPath = join(dir, 'urls.json');
	const urls = readJson<UrlMap>(urlsPath, {});
	const isNewCollection = Object.keys(urls).length === 0;
	const round = new Date().toISOString().slice(0, 16).replace(':', '-') + 'Z';
	const report: string[] = [];

	const collectOutlet = async (name: string, feedUrl: string) => {
		if (isNewCollection) {
			const feed = await get(feedUrl);
			if (!feed.ok) return void report.push(`${name}: feed ${feed.status || 'unreachable'}`);
			try {
				urls[name] = (await parseFeedItems(feed.text)).map((item) => item.url).filter(Boolean).slice(0, perOutlet);
			} catch {
				return void report.push(`${name}: feed unreadable`);
			}
		}
		const articleUrls = urls[name] ?? [];
		if (articleUrls.length === 0) return;

		const outletDir = join(dir, 'rounds', round, name);
		mkdirSync(outletDir, { recursive: true });
		let saved = 0;
		for (const [index, url] of articleUrls.entries()) {
			const page = await get(url);
			if (page.ok && page.text.length > MIN_PAGE_BYTES) {
				writeFileSync(join(outletDir, `${index}.html`), page.text);
				saved++;
			}
			await new Promise((resolve) => setTimeout(resolve, PAUSE_BETWEEN_ARTICLES_MS));
		}
		report.push(`${name}: ${saved}/${articleUrls.length}`);
	};

	// A collection started from a hand-written urls.json (see README, "Collect
	// chosen pages") has groups that are in no feed list: re-fetch those too.
	const known = new Set(feeds.map((feed) => feed.name));
	const handPicked = Object.keys(urls).filter((name) => !known.has(name)).map((name) => ({ name, url: '' }));
	const queue = isNewCollection ? [...feeds] : [...feeds.filter((feed) => urls[feed.name]), ...handPicked];
	const worker = async () => {
		for (let feed = queue.shift(); feed; feed = queue.shift()) await collectOutlet(feed.name, feed.url);
	};
	await Promise.all(Array.from({ length: PARALLEL_OUTLETS }, worker));

	mkdirSync(dir, { recursive: true });
	if (isNewCollection) writeFileSync(urlsPath, JSON.stringify(urls, null, '\t'));
	console.log(`Collection "${collection}", round ${round} (${isNewCollection ? 'new collection' : 're-fetch'})`);
	console.log(report.sort().join('\n'));
}

main().then(() => process.exit(0), (err) => {
	console.error('corpus:collect failed:', err);
	process.exit(1);
});
