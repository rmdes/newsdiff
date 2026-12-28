import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const USER_AGENT = 'NewsDiff/0.1 (+https://github.com/rmdes/newsdiff; WebSub subscriber)';

export function newHubSecret(): string {
	return randomBytes(32).toString('hex');
}

/**
 * Subscribe to a WebSub hub for a feed.
 * Returns the secret used for HMAC verification of content delivery.
 */
export async function subscribeToHub(params: {
	hubUrl: string;
	feedUrl: string;
	callbackUrl: string;
	leaseSeconds?: number;
	/** Secret to (re)use; a fresh one is generated when omitted. */
	secret?: string;
}): Promise<{ secret: string }> {
	const secret = params.secret ?? newHubSecret();

	const body = new URLSearchParams({
		'hub.mode': 'subscribe',
		'hub.topic': params.feedUrl,
		'hub.callback': params.callbackUrl,
		'hub.secret': secret,
		'hub.lease_seconds': String(params.leaseSeconds || 86400 * 10) // 10 days default
	});

	const response = await fetch(params.hubUrl, {
		method: 'POST',
		headers: {
			'User-Agent': USER_AGENT,
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: body.toString(),
		signal: AbortSignal.timeout(15000)
	});

	// 202 Accepted means the hub will verify async
	// 204 No Content means immediate verification succeeded
	if (response.status !== 202 && response.status !== 204) {
		const text = await response.text().catch(() => '');
		throw new Error(`Hub subscription failed: ${response.status} ${text.slice(0, 200)}`);
	}

	console.log(`WebSub: subscription requested for ${params.feedUrl} via ${params.hubUrl}`);
	return { secret };
}

/**
 * Unsubscribe from a WebSub hub.
 */
export async function unsubscribeFromHub(params: {
	hubUrl: string;
	feedUrl: string;
	callbackUrl: string;
}): Promise<void> {
	const body = new URLSearchParams({
		'hub.mode': 'unsubscribe',
		'hub.topic': params.feedUrl,
		'hub.callback': params.callbackUrl
	});

	await fetch(params.hubUrl, {
		method: 'POST',
		headers: {
			'User-Agent': USER_AGENT,
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: body.toString(),
		signal: AbortSignal.timeout(15000)
	}).catch(() => {});
}

/** Algorithms the WebSub spec allows in X-Hub-Signature. */
const HUB_SIGNATURE_ALGORITHMS = new Set(['sha1', 'sha256', 'sha384', 'sha512']);

/**
 * Verify a hub's content-delivery signature ("X-Hub-Signature: <algo>=<hex>").
 * Fails closed: no stored secret, no header, an unknown algorithm or a
 * malformed value are all rejections. We always subscribe with a secret, so an
 * unsigned push can never be legitimate.
 */
export function verifyHubSignature(body: Buffer, header: string | null, secret: string | null): boolean {
	if (!secret || !header) return false;

	const separator = header.indexOf('=');
	if (separator === -1) return false;
	const algorithm = header.slice(0, separator).toLowerCase();
	if (!HUB_SIGNATURE_ALGORITHMS.has(algorithm)) return false;

	const expected = createHmac(algorithm, secret).update(body).digest();
	const hex = header.slice(separator + 1);
	// Buffer.from(…, 'hex') silently stops at the first bad character.
	if (!/^[0-9a-f]+$/i.test(hex)) return false;
	const received = Buffer.from(hex, 'hex');
	return received.length === expected.length && timingSafeEqual(received, expected);
}

/** Renew a hub lease once it is this close to expiring. */
export const HUB_RENEW_BEFORE_MS = 24 * 60 * 60 * 1000;

/**
 * Should we (re)subscribe to the hub a feed advertises? Yes for a new or
 * changed hub, and for a confirmed lease that is about to run out. A
 * subscription the hub has not confirmed yet (no expiry) is left alone.
 */
export function needsHubSubscription(
	feed: { hubUrl: string | null; hubLeaseExpiry: Date | null },
	discoveredHubUrl: string | null,
	now: number = Date.now()
): boolean {
	if (!discoveredHubUrl) return false;
	if (discoveredHubUrl !== feed.hubUrl) return true;
	// No recorded expiry = subscribed before leases were tracked; ask again.
	return feed.hubLeaseExpiry === null || feed.hubLeaseExpiry.getTime() - now < HUB_RENEW_BEFORE_MS;
}

const MIN_RECORDED_LEASE_MS = 2 * HUB_RENEW_BEFORE_MS;
const MAX_RECORDED_LEASE_MS = 10 * 24 * 60 * 60 * 1000; // what subscribeToHub asks for

/**
 * Expiry to record when a hub confirms a subscription. The confirmation is an
 * unauthenticated GET, so the lease is clamped: never beyond the 10 days we
 * request (a forged huge value must not switch renewal off), and never under
 * two days (a short lease would otherwise re-subscribe on every poll; polling
 * covers the gap). Null for a missing or invalid value.
 */
export function confirmedLeaseExpiry(leaseSeconds: string | null, now: number = Date.now()): Date | null {
	const seconds = Number(leaseSeconds);
	if (!leaseSeconds || !Number.isFinite(seconds) || seconds <= 0) return null;
	return new Date(now + Math.min(Math.max(seconds * 1000, MIN_RECORDED_LEASE_MS), MAX_RECORDED_LEASE_MS));
}
