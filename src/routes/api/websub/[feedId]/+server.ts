import type { RequestHandler } from './$types';
import { error } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { feeds } from '$lib/server/db/schema';
import { eq } from 'drizzle-orm';
import { parseFeedItems } from '$lib/server/services/feed-parser';
import { processArticle } from '$lib/server/workers/feed-poller';
import { verifyHubSignature, confirmedLeaseExpiry } from '$lib/server/services/websub';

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

	// Only confirm what we actually asked for: the topic must be this feed, and
	// we must have requested a subscription. The poller stamps hubLeaseExpiry
	// just BEFORE asking the hub (hubs may call back before that request even
	// returns, so the secret is not stored yet and cannot be the marker). We
	// never request unsubscription, so those confirmations are refused too.
	// Refusing (404) tells the hub the request is not ours, per the WebSub spec.
	if (topic !== feed.url) {
		console.warn(`WebSub: topic mismatch for feed ${feedId}: ${topic} !== ${feed.url}`);
		throw error(404, 'Topic mismatch');
	}
	const expiry = confirmedLeaseExpiry(leaseSeconds);
	if (mode !== 'subscribe' || !feed.hubLeaseExpiry || !expiry) {
		console.warn(`WebSub: refused unexpected "${mode}" confirmation for feed ${feedId}`);
		throw error(404, 'Not found');
	}

	await db.update(feeds).set({ hubLeaseExpiry: expiry }).where(eq(feeds.id, feedId));
	console.log(`WebSub: verified subscription for feed ${feedId} (${feed.name}), lease ${leaseSeconds}s`);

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
