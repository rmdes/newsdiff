import type { PageServerLoad } from './$types';
import { db } from '$lib/server/db';
import { diffs, articles, feeds } from '$lib/server/db/schema';
import { eq, and, desc, inArray, max } from 'drizzle-orm';

const PER_PAGE = 20;

export const load: PageServerLoad = async ({ url }) => {
	const showBoring = url.searchParams.get('boring') === '1';
	const feedFilter = url.searchParams.get('feed');
	const feedId = Number(feedFilter);
	const page = Math.max(1, Math.floor(Number(url.searchParams.get('page'))) || 1);

	// Page by ARTICLE, newest visible change first. One extra row tells us
	// whether a next page exists.
	const latestChange = max(diffs.createdAt);
	const pageArticles = await db
		.select({ articleId: diffs.articleId })
		.from(diffs)
		.innerJoin(articles, eq(diffs.articleId, articles.id))
		.where(and(
			showBoring ? undefined : eq(diffs.isBoring, false),
			feedFilter && Number.isInteger(feedId) ? eq(articles.feedId, feedId) : undefined
		))
		.groupBy(diffs.articleId)
		.orderBy(desc(latestChange), desc(diffs.articleId))
		.limit(PER_PAGE + 1)
		.offset((page - 1) * PER_PAGE);

	const hasNext = pageArticles.length > PER_PAGE;
	const articleIds = pageArticles.slice(0, PER_PAGE).map((a) => a.articleId);
	const allFeeds = await db.select().from(feeds).orderBy(feeds.name);

	if (articleIds.length === 0) {
		return { groups: [], feeds: allFeeds, page, hasNext: false, showBoring, feedFilter };
	}

	// Every diff of those articles (boring ones too, for the counts) — without
	// the diff HTML or article bodies, which the list never shows.
	const versionColumns = { columns: { title: true, versionNumber: true } } as const;
	const pageDiffs = await db.query.diffs.findMany({
		where: inArray(diffs.articleId, articleIds),
		columns: { diffHtml: false },
		with: {
			article: { with: { feed: true } },
			oldVersion: versionColumns,
			newVersion: versionColumns
		},
		orderBy: [desc(diffs.createdAt), desc(diffs.id)]
	});

	const groups = articleIds.flatMap((articleId) => {
		const allDiffs = pageDiffs.filter((d) => d.articleId === articleId);
		const visibleDiffs = showBoring ? allDiffs : allDiffs.filter((d) => !d.isBoring);
		if (visibleDiffs.length === 0) return [];
		return [{
			articleId,
			article: allDiffs[0].article,
			latestDiff: visibleDiffs[0],
			olderDiffs: visibleDiffs.slice(1),
			totalChanges: allDiffs.length,
			visibleChanges: visibleDiffs.length,
			boringCount: allDiffs.filter((d) => d.isBoring).length
		}];
	});

	return { groups, feeds: allFeeds, page, hasNext, showBoring, feedFilter };
};
