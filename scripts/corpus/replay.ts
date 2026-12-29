/**
 * Replay two rounds of a corpus collection through NewsDiff's real pipeline —
 * extractor, differ, noise filter, furniture rule — and report what changed and
 * whether each change would be shown or hidden.
 *
 *   npm run corpus:replay                               # first vs latest round of "default"
 *   npm run corpus:replay -- breaking --from=<round> --to=<round>
 *   npm run corpus:replay -- --detail                   # print the changed lines
 *   npm run corpus:replay -- --json=before.json         # save the verdicts…
 *   npm run corpus:replay -- --compare=before.json      # …and see which ones a code change flipped
 *
 * With <collection>/labels.json present ({ "<outlet>/<n>|<from>|<to>": "edit" | "noise" })
 * it also scores the code: edits hidden (must be none) and noise shown.
 * See scripts/corpus/README.md.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { diffLines } from 'diff';
import { JSDOM } from 'jsdom';
import { evaluateChange } from '../../src/lib/server/services/differ';
import { extractArticle } from '../../src/lib/server/services/extractor';
import { sharedLines } from '../../src/lib/server/services/furniture-lines';
import { collectionDir, listRounds, parseArgs, readJson, type UrlMap } from './shared';

interface Page {
	outlet: string;
	index: number;
	url: string;
	title: string | null;
	isLiveBlog: boolean;
	content: string | null;
	/** Text the page itself marks as a timestamp (<time>, datetime, schema.org dates). */
	times: string[];
}

interface Change {
	key: string;
	outlet: string;
	isLiveBlog: boolean;
	titleChanged: boolean;
	/** Changed lines that are the article's own / that the outlet's other articles also carry. */
	ownLines: string[];
	furnitureLines: number;
	hidden: boolean;
}

type Label = 'edit' | 'noise';

const MAX_PAGE_CHARS = 4_000_000;
const DETAIL_LINES = 6;
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

const { positional, flags } = parseArgs(process.argv.slice(2));
const collection = positional[0] || 'default';

/** Extract every page of a round. Cached per extractor version: extraction is the slow part. */
async function extractRound(round: string, urls: UrlMap): Promise<Page[]> {
	const roundDir = join(collectionDir(collection), 'rounds', round);
	const extractorSource = readFileSync(new URL('../../src/lib/server/services/extractor.ts', import.meta.url));
	const version = createHash('sha256').update(extractorSource).digest('hex').slice(0, 10);
	const cachePath = join(roundDir, `.extracted-${version}.json`);
	if (existsSync(cachePath)) return JSON.parse(readFileSync(cachePath, 'utf8')) as Page[];

	const pages: Page[] = [];
	for (const outlet of readdirSync(roundDir).filter((name) => !name.startsWith('.'))) {
		for (const file of readdirSync(join(roundDir, outlet))) {
			const index = Number(file.replace('.html', ''));
			const url = urls[outlet]?.[index];
			const html = readFileSync(join(roundDir, outlet, file), 'utf8');
			if (!url || html.length > MAX_PAGE_CHARS) continue;

			const extracted = await extractArticle(html, url).catch(() => null);
			pages.push({
				outlet,
				index,
				url,
				title: extracted?.title ?? null,
				isLiveBlog: extracted?.isLiveBlog ?? false,
				content: extracted?.content ?? null,
				times: markedTimes(html)
			});
		}
	}
	writeFileSync(cachePath, JSON.stringify(pages));
	return pages;
}

function markedTimes(html: string): string[] {
	try {
		const document = new JSDOM(html).window.document;
		const marked = document.querySelectorAll('time, [datetime], [itemprop="datePublished"], [itemprop="dateModified"]');
		const texts = [...marked].map((element) => squash((element as Element).textContent || ''));
		return [...new Set(texts.filter((text) => text.length > 0 && text.length < 120))];
	} catch {
		return [];
	}
}

const pageKey = (page: Page) => `${page.outlet}/${page.index}`;

function findChanges(before: Page[], after: Page[]): { pairs: number; changes: Change[] } {
	const afterByKey = new Map(after.map((page) => [pageKey(page), page]));
	const changes: Change[] = [];
	let pairs = 0;

	for (const old of before) {
		const now = afterByKey.get(pageKey(old));
		if (!old.content || !now?.content) continue;
		pairs++;
		if (old.content === now.content && old.title === now.title) continue;

		// What the feed's other articles carry, as the poller would see it: their two latest versions.
		const siblings = before
			.filter((page) => page.outlet === old.outlet && page.index !== old.index && page.content)
			.map((page) => [page.content!, afterByKey.get(pageKey(page))?.content].filter((text): text is string => !!text));
		const furniture = sharedLines(siblings);

		const verdict = evaluateChange(old.title, old.content, now.title, now.content, { isLiveBlog: now.isLiveBlog, furniture });
		const changedLines = diffLines(old.content, now.content)
			.filter((part) => part.added || part.removed)
			.flatMap((part) => part.value.split('\n').map(squash).filter(Boolean).map((line) => ({ line, sign: part.added ? '+' : '-' })));

		changes.push({
			key: pageKey(old),
			outlet: old.outlet,
			isLiveBlog: now.isLiveBlog,
			titleChanged: verdict.titleChanged,
			ownLines: changedLines.filter(({ line }) => !furniture.has(line)).map(({ line, sign }) => `${sign} ${line}`),
			furnitureLines: changedLines.filter(({ line }) => furniture.has(line)).length,
			hidden: verdict.isBoring
		});
	}
	return { pairs, changes };
}

function printReport(from: string, to: string, pairs: number, changes: Change[], labels: Record<string, Label>) {
	const shown = changes.filter((change) => !change.hidden);
	console.log(`Collection "${collection}": ${from} → ${to}`);
	console.log(`${pairs} articles compared, ${changes.length} changed: ${shown.length} shown, ${changes.length - shown.length} hidden\n`);

	for (const change of changes) {
		const label = labels[`${change.key}|${from}|${to}`];
		const wrong = (label === 'edit' && change.hidden) || (label === 'noise' && !change.hidden);
		console.log(
			`${change.hidden ? 'hidden' : 'SHOWN '} ${change.key.padEnd(20)}${change.isLiveBlog ? ' live' : '     '}` +
				`${change.titleChanged ? ' title' : '      '}  own lines ${String(change.ownLines.length).padStart(3)}, furniture ${String(change.furnitureLines).padStart(3)}` +
				`${label ? `  [${label}${wrong ? ' — WRONG' : ''}]` : ''}`
		);
		if (flags.detail) for (const line of change.ownLines.slice(0, DETAIL_LINES)) console.log(`         ${line.slice(0, 140)}`);
	}

	const labelled = changes.filter((change) => labels[`${change.key}|${from}|${to}`]);
	if (labelled.length > 0) {
		const is = (change: Change, label: Label) => labels[`${change.key}|${from}|${to}`] === label;
		const editsHidden = labelled.filter((change) => is(change, 'edit') && change.hidden);
		const noiseShown = labelled.filter((change) => is(change, 'noise') && !change.hidden);
		console.log(`\nLabelled: ${labelled.length} of ${changes.length}`);
		console.log(`  real edits hidden: ${editsHidden.length}${editsHidden.length ? ' — ' + editsHidden.map((c) => c.key).join(' ') : ''}`);
		console.log(`  noise shown:       ${noiseShown.length}${noiseShown.length ? ' — ' + noiseShown.map((c) => c.key).join(' ') : ''}`);
	}
}

function printFlips(baselinePath: string, changes: Change[]) {
	const baseline = readJson<Record<string, boolean>>(baselinePath, {});
	const flips = changes.filter((change) => change.key in baseline && baseline[change.key] !== change.hidden);
	console.log(`\nCompared with ${baselinePath}: ${flips.length} verdict(s) flipped`);
	for (const change of flips) console.log(`  ${change.key}: ${baseline[change.key] ? 'hidden → SHOWN' : 'shown → HIDDEN'}`);
}

async function main() {
	const rounds = listRounds(collection);
	if (rounds.length < 2) throw new Error(`Collection "${collection}" needs two rounds; it has ${rounds.length}. Run corpus:collect again later.`);
	const from = flags.from || rounds[0];
	const to = flags.to || rounds[rounds.length - 1];
	for (const round of [from, to]) if (!rounds.includes(round)) throw new Error(`No round "${round}". Rounds: ${rounds.join(', ')}`);

	const dir = collectionDir(collection);
	const urls = readJson<UrlMap>(join(dir, 'urls.json'), {});
	const { pairs, changes } = findChanges(await extractRound(from, urls), await extractRound(to, urls));

	printReport(from, to, pairs, changes, readJson<Record<string, Label>>(join(dir, 'labels.json'), {}));
	if (flags.compare) printFlips(flags.compare, changes);
	if (flags.json) writeFileSync(flags.json, JSON.stringify(Object.fromEntries(changes.map((change) => [change.key, change.hidden])), null, '\t'));
}

main().then(() => process.exit(0), (err) => {
	console.error(`corpus:replay failed: ${err.message || err}`);
	process.exit(1);
});
