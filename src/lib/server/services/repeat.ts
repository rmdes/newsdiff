import { sql } from 'drizzle-orm';
import { db } from '../db';

export interface ArticleState {
	title: string | null;
	contentHash: string;
}

const MIN_EARLIER_OCCURRENCES = 2;

/**
 * A page can flip between two states for ever — two server variants, an A/B
 * test, a rotating banner of its own. Each flip is a change, but only the first
 * is news.
 *
 * True when this article has already been shown going from exactly this state
 * to exactly that one at least MIN_EARLIER_OCCURRENCES times. A change, its
 * revert, and the same change made again are therefore all shown; only from
 * the third identical transition on is it treated as a page flapping.
 *
 * Earlier diffs that were themselves hidden do not count: a transition nobody
 * was shown must not suppress the next one.
 *
 * ponytail: scans the article's diffs without an index on diffs.article_id;
 * add one if recording a diff gets slow on a large instance.
 */
export async function isRepeatedChange(articleId: number, from: ArticleState, to: ArticleState, beforeDiffId?: number): Promise<boolean> {
	const rows = (await db.execute(sql`
		select count(*)::int as n from diffs d
		join versions o on o.id = d.old_version_id
		join versions n on n.id = d.new_version_id
		where d.article_id = ${articleId} and not d.is_boring
			and o.content_hash = ${from.contentHash} and o.title is not distinct from ${from.title}
			and n.content_hash = ${to.contentHash} and n.title is not distinct from ${to.title}
			and (${beforeDiffId ?? null}::int is null or d.id < ${beforeDiffId ?? null}::int)
	`)) as unknown as { n: number }[];
	return (rows[0]?.n ?? 0) >= MIN_EARLIER_OCCURRENCES;
}
