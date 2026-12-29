import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '../db';
import { articles } from '../db/schema';

import { sharedLines } from './furniture-lines';

export { sharedLines, withoutFurniture } from './furniture-lines';

/** Other articles of the feed to compare against. */
const COMPARE_ARTICLES = 20;

/** Furniture lines for one article: what the feed's other recently checked articles share. */
export async function loadFurniture(feedId: number, articleId: number, navLines: Iterable<string> = []): Promise<Set<string>> {
	const others = await db
		.select({ id: articles.id })
		.from(articles)
		.where(and(eq(articles.feedId, feedId), ne(articles.id, articleId)))
		.orderBy(sql`${articles.lastCheckedAt} desc nulls last`)
		.limit(COMPARE_ARTICLES);
	if (others.length < 2) return new Set();

	// The two latest versions of each, so a line a sibling has just lost still counts.
	const ids = sql.join(others.map((o) => sql`${o.id}`), sql`, `);
	const rows = (await db.execute(sql`
		select article_id, content_text from (
			select article_id, content_text,
				row_number() over (partition by article_id order by version_number desc) as rn
			from versions where article_id in (${ids})
		) latest where rn <= 2
	`)) as unknown as { article_id: number; content_text: string }[];

	const byArticle = new Map<number, string[]>();
	for (const row of rows) byArticle.set(row.article_id, [...(byArticle.get(row.article_id) ?? []), row.content_text]);
	return sharedLines([...byArticle.values()], navLines);
}
