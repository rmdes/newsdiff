import { Worker, type Job } from 'bullmq';
import { evaluateChange } from '../services/differ';
import { loadFurniture } from '../services/furniture';
import { getRedisConnection } from './connection';
import { db } from '../db';
import { diffs, socialPosts } from '../db/schema';
import { eq } from 'drizzle-orm';
import { generateDiffCard, generateAltText } from '../services/card-generator';
import { postToBluesky, buildBlueskyPost, isBlueskyConfigured, type BlueskyEmbed } from '../services/bluesky';
import { publishDiff as publishApDiff } from '../../../bot/index';
import { loadBotProfile } from '../bot-profile';
import { resolveThread } from '../services/thread';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { LiveEntry } from '../services/live-entries';

export interface SyndicateJobData {
	diffId: number;
}

const IMAGE_DIR = process.env.IMAGE_DIR || './images';

type DiffWithVersions = {
	articleId: number;
	article: { isLiveBlog: boolean; feed: { id: number; siteName: string | null; ignoreTitleChanges: boolean } };
	oldVersion: { title: string | null; contentText: string; timeMarks: string[] | null; navLines: string[] | null; liveEntries: LiveEntry[] | null };
	newVersion: { title: string | null; contentText: string; timeMarks: string[] | null; navLines: string[] | null; liveEntries: LiveEntry[] | null };
};

/** True when the change is worth showing only if page furniture counts as content. */
async function isFurnitureOnly(diff: DiffWithVersions): Promise<boolean> {
	const furniture = await loadFurniture(diff.article.feed.id, diff.articleId, [...(diff.oldVersion.navLines ?? []), ...(diff.newVersion.navLines ?? [])]);
	if (furniture.size === 0) return false;
	const judge = (known: ReadonlySet<string> | undefined) =>
		evaluateChange(diff.oldVersion.title, diff.oldVersion.contentText, diff.newVersion.title, diff.newVersion.contentText, {
			siteName: diff.article.feed.siteName,
			ignoreTitleChanges: diff.article.feed.ignoreTitleChanges,
			isLiveBlog: diff.article.isLiveBlog,
			timeMarks: { old: diff.oldVersion.timeMarks, new: diff.newVersion.timeMarks },
			liveEntries: { old: diff.oldVersion.liveEntries, new: diff.newVersion.liveEntries },
			furniture: known
		}).isBoring;
	return judge(furniture) && !judge(undefined);
}

async function syndicate(job: Job<SyndicateJobData>) {
	const diff = await db.query.diffs.findFirst({
		where: eq(diffs.id, job.data.diffId),
		with: {
			article: { with: { feed: true } },
			oldVersion: true,
			newVersion: true
		}
	});

	if (!diff || diff.isBoring) return;

	// Page furniture is judged again here: when the diff was recorded, the feed's
	// other articles may not have been re-fetched yet, so a banner that had just
	// appeared everywhere could not be recognised on the first article processed.
	if (await isFurnitureOnly(diff)) {
		await db.update(diffs).set({ isBoring: true }).where(eq(diffs.id, diff.id));
		return;
	}

	const botProfile = await loadBotProfile();
	const apPrefix = botProfile.postPrefix || '';
	const apSuffix = botProfile.postSuffix || '';
	const bskyPrefix = botProfile.bskyPostPrefix || apPrefix;
	const bskySuffix = botProfile.bskyPostSuffix || apSuffix;

	const cardData = {
		feedName: diff.article.feed.name,
		articleTitle: diff.newVersion.title || diff.oldVersion.title || 'Untitled',
		titleChanged: diff.titleChanged,
		contentChanged: diff.contentChanged,
		charsAdded: diff.charsAdded,
		charsRemoved: diff.charsRemoved,
		oldTitle: diff.titleChanged ? (diff.oldVersion.title || undefined) : undefined,
		newTitle: diff.titleChanged ? (diff.newVersion.title || undefined) : undefined,
		diffHtml: diff.diffHtml
	};

	const imageBuffer = await generateDiffCard(cardData);
	const altText = generateAltText(cardData);

	await mkdir(IMAGE_DIR, { recursive: true });
	const imagePath = join(IMAGE_DIR, `diff-${diff.id}.png`);
	await writeFile(imagePath, imageBuffer);

	// Build the public image URL for ActivityPub (needs full URL, not blob)
	const origin = process.env.ORIGIN || process.env.BOT_ORIGIN || '';
	const imageUrl = `${origin}/api/diff/${diff.id}/image.png`;
	const archiveUrl = diff.newVersion.archiveUrl || undefined;

	// Existing posts for this article, across platforms
	const existingPosts = await db
		.select({
			id: socialPosts.id,
			platform: socialPosts.platform,
			postUri: socialPosts.postUri,
			threadRootUri: socialPosts.threadRootUri
		})
		.from(socialPosts)
		.innerJoin(diffs, eq(socialPosts.diffId, diffs.id))
		.where(eq(diffs.articleId, diff.articleId));

	// ── Bluesky ──
	const bskyHandle = process.env.BLUESKY_HANDLE;
	const bskyPassword = process.env.BLUESKY_PASSWORD;

	if (isBlueskyConfigured(bskyHandle, bskyPassword)) {
		// Bluesky refs are stored as "uri|cid"
		const parseRef = (ref: string) => {
			const [uri, cid] = ref.split('|');
			return { uri, cid };
		};
		const formatRef = (ref: { uri: string; cid: string }) => `${ref.uri}|${ref.cid}`;

		const thread = resolveThread(existingPosts, 'bluesky');
		let rootRef = thread.root ? parseRef(thread.root) : undefined;

		try {
			if (!rootRef) {
				const rootPost = buildBlueskyPost({
					isRoot: true, articleUrl: diff.article.url,
					articleTitle: cardData.articleTitle, feedName: diff.article.feed.name
				});
				const rootEmbed: BlueskyEmbed = {
					type: 'external',
					uri: diff.article.url,
					title: cardData.articleTitle,
					description: `${diff.article.feed.name} — tracked by NewsDiff`
				};
				rootRef = await postToBluesky({
					handle: bskyHandle!, password: bskyPassword!, text: rootPost.text,
					embed: rootEmbed
				});
			}
			const parentRef = thread.parent ? parseRef(thread.parent) : rootRef;

			const diffPageUrl = `${origin}/diff/${diff.id}`;
			const replyPost = buildBlueskyPost({
				isRoot: false, articleUrl: diff.article.url,
				articleTitle: cardData.articleTitle, feedName: diff.article.feed.name,
				titleChanged: diff.titleChanged, contentChanged: diff.contentChanged,
				charsAdded: diff.charsAdded, charsRemoved: diff.charsRemoved,
				diffPageUrl, archiveUrl, prefix: bskyPrefix, suffix: bskySuffix
			});

			const embedType = (process.env.BLUESKY_EMBED_TYPE === 'card') ? 'external' as const : 'image' as const;
			const embed: BlueskyEmbed = embedType === 'image'
				? { type: 'image', imageBuffer, imageAlt: altText }
				: {
					type: 'external',
					uri: `${origin}/diff/${diff.id}`,
					title: replyPost.text.split('\n')[0],
					description: `+${diff.charsAdded} / -${diff.charsRemoved} chars — ${diff.article.feed.name}`,
					imageBuffer, imageAlt: altText
				};

			const result = await postToBluesky({
				handle: bskyHandle!, password: bskyPassword!, text: replyPost.text,
				embed, replyTo: parentRef, rootRef
			});

			await db.insert(socialPosts).values({
				diffId: diff.id, platform: 'bluesky',
				postUri: formatRef(result),
				threadRootUri: formatRef(rootRef),
				imagePath, postedAt: new Date()
			});

			console.log(`Bluesky: posted diff ${diff.id} for "${cardData.articleTitle}"`);
		} catch (err: any) {
			console.error(`Bluesky post failed for diff ${diff.id}:`, err.message);
			// Keep the root if it went out, so the next diff reuses it instead of
			// posting a second "Tracking:" root for the same article.
			await db.insert(socialPosts).values({
				diffId: diff.id, platform: 'bluesky', imagePath, error: err.message,
				threadRootUri: rootRef ? formatRef(rootRef) : null
			});
		}
	}

	// ── ActivityPub (Botkit) ──
	try {
		const thread = resolveThread(existingPosts, 'activitypub');

		const result = await publishApDiff({
			articleTitle: cardData.articleTitle,
			articleUrl: diff.article.url,
			feedName: diff.article.feed.name,
			titleChanged: diff.titleChanged,
			contentChanged: diff.contentChanged,
			charsAdded: diff.charsAdded,
			charsRemoved: diff.charsRemoved,
			imageUrl,
			diffPageUrl: `${origin}/diff/${diff.id}`,
			archiveUrl,
			prefix: apPrefix,
			suffix: apSuffix,
			replyToId: thread.parent ?? undefined
		});

		await db.insert(socialPosts).values({
			diffId: diff.id,
			platform: 'activitypub',
			postUri: result.id,
			threadRootUri: thread.root ?? result.id,
			imagePath,
			postedAt: new Date()
		});

		console.log(`ActivityPub: posted diff ${diff.id} for "${cardData.articleTitle}"`);
	} catch (err: any) {
		console.error(`ActivityPub post failed for diff ${diff.id}:`, err.message);
		await db.insert(socialPosts).values({
			diffId: diff.id, platform: 'activitypub', imagePath, error: err.message
		});
	}
}

// Minimum gap between syndication posts (default: 5 minutes).
// Prevents flooding followers when many diffs arrive at once.
// Override with SYNDICATE_RATE_MS env var (milliseconds).
const SYNDICATE_RATE_MS = Number(process.env.SYNDICATE_RATE_MS) || 5 * 60 * 1000;

export function createSyndicatorWorker() {
	const worker = new Worker<SyndicateJobData>('syndicate', syndicate, {
		connection: getRedisConnection(),
		concurrency: 1,
		limiter: { max: 1, duration: SYNDICATE_RATE_MS }
	});

	worker.on('failed', (job, err) => {
		console.error(`Syndication job ${job?.id} failed:`, err.message);
	});

	return worker;
}
