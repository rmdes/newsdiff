import { Worker, type Job } from 'bullmq';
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

export interface SyndicateJobData {
	diffId: number;
}

const IMAGE_DIR = process.env.IMAGE_DIR || './images';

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
