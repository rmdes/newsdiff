import type { RequestHandler } from './$types';
import { error } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { feeds } from '$lib/server/db/schema';
import { eq } from 'drizzle-orm';
import { parseFeedItems } from '$lib/server/services/feed-parser';
import { processArticle } from '$lib/server/workers/feed-poller';
import { verifyHubSignature } from '$lib/server/services/websub';

/**
 * WebSub verification callback (GET).
 * The hub sends a challenge that we echo back to confirm our subscription.
 */
export const GET: RequestHandler = async ({ params, url }) => {
	const feedId = Number(params.feedId);
	if (isNaN(feedId)) throw error(404, 'Not found');

	const mode = url.searchParams.get('hub.mode');
	const topic = url.searchParams.get('hub.topic');
	const challenge = url.searchParams.get('hub.challenge');
	const leaseSeconds = url.searchParams.get('hub.lease_seconds');

	if (!challenge) throw error(400, 'Missing hub.challenge');

	// Verify the feed exists
	const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, feedId) });
	if (!feed) throw error(404, 'Feed not found');

	// Verify the topic matches our feed URL
	if (topic && topic !== feed.url) {
		console.warn(`WebSub: topic mismatch for feed ${feedId}: ${topic} !== ${feed.url}`);
		throw error(404, 'Topic mismatch');
	}

	if (mode === 'subscribe' && leaseSeconds) {
		const expiry = new Date(Date.now() + Number(leaseSeconds) * 1000);
		await db.update(feeds).set({ hubLeaseExpiry: expiry }).where(eq(feeds.id, feedId));
		console.log(`WebSub: verified subscription for feed ${feedId} (${feed.name}), lease ${leaseSeconds}s`);
	} else if (mode === 'unsubscribe') {
		await db.update(feeds).set({ hubUrl: null, hubSecret: null, hubLeaseExpiry: null }).where(eq(feeds.id, feedId));
		console.log(`WebSub: verified unsubscription for feed ${feedId} (${feed.name})`);
	}

	// Echo the challenge back as plain text
	return new Response(challenge, {
		status: 200,
		headers: { 'Content-Type': 'text/plain' }
	});
};

/**
 * WebSub content delivery callback (POST).
 * The hub pushes updated feed content when the source changes.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	const feedId = Number(params.feedId);
	if (isNaN(feedId)) throw error(404, 'Not found');

	const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, feedId) });
	if (!feed || !feed.isActive) throw error(404, 'Feed not found');

	// Every push must carry a valid HMAC of the raw body. Unsigned pushes are
	// rejected: this endpoint fetches the URLs in the body and can post publicly.
	const rawBody = Buffer.from(await request.arrayBuffer());
	if (!verifyHubSignature(rawBody, request.headers.get('x-hub-signature'), feed.hubSecret)) {
		console.warn(`WebSub: rejected push for feed ${feedId} (missing or invalid signature)`);
		throw error(403, 'Invalid signature');
	}
	// TextDecoder (unlike Buffer#toString) drops a UTF-8 BOM, as request.text() did.
	const body = new TextDecoder().decode(rawBody);

	console.log(`WebSub: received push for feed ${feedId} (${feed.name})`);

	// Parse the pushed feed content
	const items = await parseFeedItems(body);

	// Process each article exactly as the poller does
	let processed = 0;
	for (const item of items) {
		try {
			await processArticle(item.url, feed);
			processed++;
		} catch (err: any) {
			console.error(`WebSub: failed to process ${item.url}: ${err.message}`);
		}
	}

	console.log(`WebSub: processed ${processed}/${items.length} articles for feed ${feedId}`);

	return new Response('ok', { status: 200 });
};
