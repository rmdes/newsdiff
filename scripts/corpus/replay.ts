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
 *   npm run corpus:replay -- --against=main --detail    # only the changes main's rules judge differently
 *
 * With <collection>/labels.json present ({ "<outlet>/<n>|<from>|<to>": "edit" | "noise" })
 * it also scores the code: edits hidden (must be none) and noise shown.
 * See scripts/corpus/README.md.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffLines } from 'diff';
import { evaluateChange } from '../../src/lib/server/services/differ';
import { extractArticle } from '../../src/lib/server/services/extractor';
import type { LiveEntry } from '../../src/lib/server/services/live-entries';
import { sharedLines, withoutFurniture } from '../../src/lib/server/services/furniture-lines';
import { collectionDir, listRounds, parseArgs, readJson, type UrlMap } from './shared';

interface Page {
	outlet: string;
	index: number;
	url: string;
	title: string | null;
	isLiveBlog: boolean;
	content: string | null;
	/** Text the page itself marks as a time (services/time-marks). */
	timeMarks: string[];
	navLines: string[];
	/** Absent in rounds extracted before entries were read. */
	liveEntries?: LiveEntry[];
}

interface Change {
	key: string;
	outlet: string;
	isLiveBlog: boolean;
	titleChanged: boolean;
	titles: [string | null, string | null];
	/** Changed lines that are the article's own / that the outlet's other articles also carry. */
	ownLines: string[];
	furnitureLines: number;
	hidden: boolean;
	/** The verdict of another revision's rules (--against), on the same furniture-free text. */
	hiddenAgainst?: boolean;
}

type Judge = (oldTitle: string | null, oldContent: string, newTitle: string | null, newContent: string, policy: { isLiveBlog: boolean }) => { isBoring: boolean };

type Label = 'edit' | 'noise';

const MAX_PAGE_CHARS = 4_000_000;
/** Files whose change invalidates cached extractions. */
const EXTRACTION_SOURCES = ['extractor.ts', 'time-marks.ts', 'nav-lines.ts', 'live-entries.ts'];
const DETAIL_LINES = 6;
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();


const { positional, flags } = parseArgs(process.argv.slice(2));
const collection = positional[0] || 'default';

/** Extract one outlet's pages of a round (runs in a child process, see extractRound). */
async function extractOutlet(round: string, outlet: string, urls: UrlMap): Promise<Page[]> {
	const outletDir = join(collectionDir(collection), 'rounds', round, outlet);
	const pages: Page[] = [];
	for (const file of readdirSync(outletDir)) {
		const index = Number(file.replace('.html', ''));
		const url = urls[outlet]?.[index];
		const html = readFileSync(join(outletDir, file), 'utf8');
		if (!url || html.length > MAX_PAGE_CHARS) continue;

		const extracted = await extractArticle(html, url).catch(() => null);
		pages.push({
			outlet,
			index,
			url,
			title: extracted?.title ?? null,
			isLiveBlog: extracted?.isLiveBlog ?? false,
			content: extracted?.content ?? null,
			timeMarks: extracted?.timeMarks ?? [],
			navLines: extracted?.navLines ?? [],
			liveEntries: extracted?.liveEntries ?? []
		});
	}
	return pages;
}

/** Extract every page of a round. Cached per extractor version: extraction is the slow part. */
async function extractRound(round: string, urls: UrlMap): Promise<Page[]> {
	const roundDir = join(collectionDir(collection), 'rounds', round);
	const version = EXTRACTION_SOURCES.reduce((hash, file) => hash.update(readFileSync(new URL(`../../src/lib/server/services/${file}`, import.meta.url))), createHash('sha256'))
		.digest('hex')
		.slice(0, 10);
	const cachePath = join(roundDir, `.extracted-${version}.json`);
	if (existsSync(cachePath)) return JSON.parse(readFileSync(cachePath, 'utf8')) as Page[];

	// One short-lived process per outlet: parsed pages are large, and a whole
	// round in one process runs out of memory.
	const pages: Page[] = [];
	for (const outlet of readdirSync(roundDir).filter((name) => !name.startsWith('.'))) {
		const part = join(roundDir, `.extracting-${outlet}.json`);
		execFileSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), collection, `--extract=${round}/${outlet}`, `--into=${part}`], {
			stdio: 'ignore'
		});
		pages.push(...(JSON.parse(readFileSync(part, 'utf8')) as Page[]));
		rmSync(part);
	}
	writeFileSync(cachePath, JSON.stringify(pages));
	return pages;
}

const pageKey = (page: Page) => `${page.outlet}/${page.index}`;

function findChanges(before: Page[], after: Page[], against?: Judge): { pairs: number; changes: Change[] } {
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
		const furniture = sharedLines(siblings, [...old.navLines, ...now.navLines]);

		const verdict = evaluateChange(old.title, old.content, now.title, now.content, {
			isLiveBlog: now.isLiveBlog,
			furniture,
			timeMarks: { old: old.timeMarks, new: now.timeMarks },
			liveEntries: { old: old.liveEntries ?? null, new: now.liveEntries ?? null }
		});
		const changedLines = diffLines(old.content, now.content)
			.filter((part) => part.added || part.removed)
			.flatMap((part) => part.value.split('\n').map(squash).filter(Boolean).map((line) => ({ line, sign: part.added ? '+' : '-' })));

		changes.push({
			key: pageKey(old),
			outlet: old.outlet,
			isLiveBlog: now.isLiveBlog,
			titleChanged: verdict.titleChanged,
			titles: [old.title, now.title],
			ownLines: changedLines.filter(({ line }) => !furniture.has(line)).map(({ line, sign }) => `${sign} ${line}`),
			furnitureLines: changedLines.filter(({ line }) => furniture.has(line)).length,
			hidden: verdict.isBoring,
			// Older rules know nothing of furniture: give them the text without it, so
			// the two verdicts differ only by the rules being compared.
			hiddenAgainst: against?.(old.title, withoutFurniture(old.content, furniture), now.title, withoutFurniture(now.content, furniture), {
				isLiveBlog: now.isLiveBlog
			}).isBoring
		});
	}
	return { pairs, changes };
}

function printReport(from: string, to: string, pairs: number, changes: Change[], labels: Record<string, Label>) {
	const shown = changes.filter((change) => !change.hidden);
	console.log(`Collection "${collection}": ${from} → ${to}`);
	console.log(`${pairs} articles compared, ${changes.length} changed: ${shown.length} shown, ${changes.length - shown.length} hidden\n`);

	const disagrees = (change: Change) => change.hiddenAgainst !== undefined && change.hiddenAgainst !== change.hidden;
	for (const change of flags.against ? changes.filter(disagrees) : changes) {
		const label = labels[`${change.key}|${from}|${to}`];
		const wrong = (label === 'edit' && change.hidden) || (label === 'noise' && !change.hidden);
		console.log(
			`${change.hidden ? 'hidden' : 'SHOWN '} ${change.key.padEnd(20)}${change.isLiveBlog ? ' live' : '     '}` +
				`${change.titleChanged ? ' title' : '      '}  own lines ${String(change.ownLines.length).padStart(3)}, furniture ${String(change.furnitureLines).padStart(3)}` +
				`${label ? `  [${label}${wrong ? ' — WRONG' : ''}]` : ''}` +
				`${disagrees(change) ? `  (${flags.against}: ${change.hiddenAgainst ? 'hidden' : 'shown'})` : ''}`
		);
		if (flags.detail && change.titleChanged) console.log(`         title - ${change.titles[0]}\n         title + ${change.titles[1]}`);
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

function printDisagreements(ref: string, changes: Change[], labels: Record<string, Label>, from: string, to: string) {
	const keys = (list: Change[]) => list.map((change) => change.key).join(' ') || '—';
	const wronglyHidden = (hiddenBy: (change: Change) => boolean | undefined) =>
		changes.filter((change) => labels[`${change.key}|${from}|${to}`] === 'edit' && hiddenBy(change)).length;
	console.log(`\nAgainst ${ref}:`);
	console.log(`  ${ref} hides, current shows: ${keys(changes.filter((c) => c.hiddenAgainst === true && !c.hidden))}`);
	console.log(`  ${ref} shows, current hides: ${keys(changes.filter((c) => c.hiddenAgainst === false && c.hidden))}`);
	console.log(`  labelled real edits hidden — ${ref}: ${wronglyHidden((c) => c.hiddenAgainst)}, current: ${wronglyHidden((c) => c.hidden)}`);
}

/** Another revision's evaluateChange, loaded from git. The copy sits beside the real one so its imports resolve. */
async function loadJudge(ref: string): Promise<{ judge: Judge; cleanup: () => void }> {
	if (!/^[\w./-]+$/.test(ref)) throw new Error(`Not a git revision: ${ref}`);
	const copy = new URL('../../src/lib/server/services/.differ-against.ts', import.meta.url);
	writeFileSync(copy, execFileSync('git', ['show', `${ref}:src/lib/server/services/differ.ts`]));
	const cleanup = () => rmSync(copy, { force: true });
	try {
		const module = (await import(copy.href)) as { evaluateChange: Judge };
		return { judge: module.evaluateChange, cleanup };
	} catch (err) {
		cleanup();
		throw err;
	}
}

function printFlips(baselinePath: string, changes: Change[]) {
	const baseline = readJson<Record<string, boolean>>(baselinePath, {});
	const flips = changes.filter((change) => change.key in baseline && baseline[change.key] !== change.hidden);
	console.log(`\nCompared with ${baselinePath}: ${flips.length} verdict(s) flipped`);
	for (const change of flips) console.log(`  ${change.key}: ${baseline[change.key] ? 'hidden → SHOWN' : 'shown → HIDDEN'}`);
}

async function main() {
	if (flags.extract) {
		const [round, outlet] = flags.extract.split('/');
		const pages = await extractOutlet(round, outlet, readJson<UrlMap>(join(collectionDir(collection), 'urls.json'), {}));
		writeFileSync(flags.into, JSON.stringify(pages));
		return;
	}
	const rounds = listRounds(collection);
	if (rounds.length < 2) throw new Error(`Collection "${collection}" needs two rounds; it has ${rounds.length}. Run corpus:collect again later.`);
	const from = flags.from || rounds[0];
	const to = flags.to || rounds[rounds.length - 1];
	for (const round of [from, to]) if (!rounds.includes(round)) throw new Error(`No round "${round}". Rounds: ${rounds.join(', ')}`);

	const dir = collectionDir(collection);
	const urls = readJson<UrlMap>(join(dir, 'urls.json'), {});
	const against = flags.against ? await loadJudge(flags.against) : undefined;
	against?.cleanup();
	const { pairs, changes } = findChanges(await extractRound(from, urls), await extractRound(to, urls), against?.judge);
	const labels = readJson<Record<string, Label>>(join(dir, 'labels.json'), {});

	printReport(from, to, pairs, changes, labels);
	if (flags.against) printDisagreements(flags.against, changes, labels, from, to);
	if (flags.compare) printFlips(flags.compare, changes);
	if (flags.json) writeFileSync(flags.json, JSON.stringify(Object.fromEntries(changes.map((change) => [change.key, change.hidden])), null, '\t'));
}

main().then(() => process.exit(0), (err) => {
	console.error(`corpus:replay failed: ${err.message || err}`);
	process.exit(1);
});
