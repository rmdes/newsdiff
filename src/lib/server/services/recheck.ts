import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import { articles } from '../db/schema';

/**
 * Re-checking articles that have scrolled off their feed.
 *
 * A feed poll only sees the items currently in the feed, so an article edited
 * after it drops out would never be noticed. Each poll therefore also re-checks
 * a few off-feed articles, tapering with time since the article was first seen
 * or last changed:
 *
 *   younger than 2 days   every 3 hours
 *   younger than 7 days   every 12 hours
 *   up to the window      every 3 days
 *   older                 never
 *
 * The window counts from first sight only, so a page whose text churns forever
 * (rotating "most read" blocks) still ages out.
 */

const DEFAULT_WINDOW_DAYS = 30;

/** Days an article keeps being re-checked. ARTICLE_RECHECK_DAYS=0 disables re-checks. */
export const RECHECK_WINDOW_DAYS = parseWindowDays(process.env.ARTICLE_RECHECK_DAYS);

/** Off-feed articles re-checked per feed poll — bounds the load on the source site. */
export const RECHECK_BATCH_SIZE = 5;

/**
 * An edit found after a longer silence than this is recorded but not posted:
 * we cannot tell when it happened. Must exceed the slowest tier (3 days).
 */
export const QUIET_CATCH_UP_MS = 4 * 24 * 60 * 60 * 1000;

export function parseWindowDays(value: string | undefined): number {
	if (value === undefined || value.trim() === '') return DEFAULT_WINDOW_DAYS;
	const days = Number(value);
	return Number.isFinite(days) && days >= 0 ? days : DEFAULT_WINDOW_DAYS;
}

/** Off-feed articles of a feed that are due, least recently checked first. */
export async function findArticlesDueForRecheck(
	feedId: number,
	windowDays: number = RECHECK_WINDOW_DAYS,
	limit: number = RECHECK_BATCH_SIZE
): Promise<(typeof articles.$inferSelect)[]> {
	if (windowDays <= 0) return [];

	const anchor = sql`coalesce(${articles.lastChangedAt}, ${articles.firstSeenAt})`;
	const interval = sql`case
		when ${anchor} > now() - interval '2 days' then interval '3 hours'
		when ${anchor} > now() - interval '7 days' then interval '12 hours'
		else interval '3 days'
	end`;

	return db
		.select()
		.from(articles)
		.where(and(
			eq(articles.feedId, feedId),
			sql`${articles.firstSeenAt} > now() - make_interval(secs => ${windowDays * 86400})`,
			// Articles still in the feed were just checked by this poll, so they
			// are never due here — no need to know which URLs the feed listed.
			sql`(${articles.lastCheckedAt} is null or ${articles.lastCheckedAt} < now() - ${interval})`
		))
		.orderBy(sql`${articles.lastCheckedAt} asc nulls first`)
		.limit(limit);
}
