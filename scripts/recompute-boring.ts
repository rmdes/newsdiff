/**
 * Re-evaluate the "boring" flag of stored diffs with the current noise filter.
 *
 * Diffs keep the verdict they got when they were recorded, so after the filter
 * changes, old diffs can be wrongly hidden (or wrongly shown) on the site.
 * A diff whose verdict flips is rewritten as the current filter sees it (flag,
 * diff HTML, counts) — it never posts or re-syndicates anything.
 *
 * Dry run (default) prints what would change; pass --apply to write.
 *
 *   node --import tsx/esm scripts/recompute-boring.ts            # dry run
 *   node --import tsx/esm scripts/recompute-boring.ts --apply
 *   node --import tsx/esm scripts/recompute-boring.ts --from-id=1500   # only diffs with id >= 1500
 */
import { asc, eq, gt } from 'drizzle-orm';
import { db } from '../src/lib/server/db/index';
import { diffs } from '../src/lib/server/db/schema';
import { evaluateChange } from '../src/lib/server/services/differ';
import { loadFurniture } from '../src/lib/server/services/furniture';
import { isRepeatedChange } from '../src/lib/server/services/repeat';

const BATCH_SIZE = 200;
const MAX_EXAMPLES = 20;
const apply = process.argv.includes('--apply');
const unknownArg = process.argv.slice(2).find((a) => a !== '--apply' && !/^--from-id=\d+$/.test(a));
if (unknownArg) throw new Error(`Unknown argument ${unknownArg} (use --apply, --from-id=N)`);
const fromId = Number(process.argv.find((a) => a.startsWith('--from-id='))?.split('=')[1] ?? 0);

async function main() {
	let lastId = Math.max(0, fromId - 1);
	let checked = 0;
	const flipped = { nowVisible: 0, nowBoring: 0 };
	const examples: string[] = [];

	for (;;) {
		const batch = await db.query.diffs.findMany({
			where: gt(diffs.id, lastId),
			columns: { id: true, isBoring: true },
			with: { article: { with: { feed: true } }, oldVersion: true, newVersion: true },
			orderBy: [asc(diffs.id)],
			limit: BATCH_SIZE
		});
		if (batch.length === 0) break;

		for (const diff of batch) {
			const change = evaluateChange(
				diff.oldVersion.title,
				diff.oldVersion.contentText,
				diff.newVersion.title,
				diff.newVersion.contentText,
				{
					siteName: diff.article.feed.siteName,
					ignoreTitleChanges: diff.article.feed.ignoreTitleChanges,
					isLiveBlog: diff.article.isLiveBlog,
					timeMarks: { old: diff.oldVersion.timeMarks, new: diff.newVersion.timeMarks },
					liveEntries: { old: diff.oldVersion.liveEntries, new: diff.newVersion.liveEntries },
					// As the feed's articles look now — not as they did when the diff was recorded.
					furniture: await loadFurniture(diff.article.feed.id, diff.article.id, [...(diff.oldVersion.navLines ?? []), ...(diff.newVersion.navLines ?? [])])
				}
			);
			const isBoring =
				change.isBoring ||
				(await isRepeatedChange(
					diff.article.id,
					{ title: diff.oldVersion.title, contentHash: diff.oldVersion.contentHash },
					{ title: diff.newVersion.title, contentHash: diff.newVersion.contentHash },
					diff.id
				));
			if (isBoring === diff.isBoring) continue;

			if (isBoring) flipped.nowBoring++;
			else flipped.nowVisible++;
			if (examples.length < MAX_EXAMPLES) {
				examples.push(`  diff ${diff.id}: ${isBoring ? 'visible -> boring' : 'boring -> visible'}  "${diff.newVersion.title ?? 'Untitled'}"`);
			}
			// Write the whole verdict: the stored HTML may lack a title block the
			// current filter now counts as the change.
			if (apply) {
				await db.update(diffs).set({
					isBoring,
					titleChanged: change.titleChanged,
					contentChanged: change.contentChanged,
					diffHtml: change.diffHtml,
					charsAdded: change.charsAdded,
					charsRemoved: change.charsRemoved
				}).where(eq(diffs.id, diff.id));
			}
		}

		checked += batch.length;
		lastId = batch[batch.length - 1].id;
	}

	console.log(`Checked ${checked} diffs.`);
	console.log(`${flipped.nowVisible} boring -> visible, ${flipped.nowBoring} visible -> boring.`);
	if (examples.length) console.log(examples.join('\n'));
	console.log(apply ? 'Changes written.' : 'Dry run — nothing written. Re-run with --apply to write.');
}

main().then(() => process.exit(0), (err) => {
	console.error('recompute-boring failed:', err);
	process.exit(1);
});
