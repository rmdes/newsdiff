import { describe, it, expect, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { subscribeToHub, verifyHubSignature } from './websub';

describe('subscribeToHub', () => {
	it('sends correct subscription parameters', async () => {
		const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
		vi.stubGlobal('fetch', fetchSpy);

		const result = await subscribeToHub({
			hubUrl: 'https://hub.example.com/hub',
			feedUrl: 'https://example.com/feed.xml',
			callbackUrl: 'https://diff.example.com/api/websub/1'
		});

		expect(result.secret).toHaveLength(64); // 32 bytes hex
		expect(fetchSpy).toHaveBeenCalledOnce();

		const [url, opts] = fetchSpy.mock.calls[0];
		expect(url).toBe('https://hub.example.com/hub');
		expect(opts.method).toBe('POST');

		const body = opts.body;
		expect(body).toContain('hub.mode=subscribe');
		expect(body).toContain('hub.topic=');
		expect(body).toContain('hub.callback=');
		expect(body).toContain('hub.secret=');

		vi.unstubAllGlobals();
	});

	it('throws on non-202/204 response', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('error', { status: 400 })));

		await expect(subscribeToHub({
			hubUrl: 'https://hub.example.com/hub',
			feedUrl: 'https://example.com/feed.xml',
			callbackUrl: 'https://diff.example.com/api/websub/1'
		})).rejects.toThrow('Hub subscription failed');

		vi.unstubAllGlobals();
	});

	it('accepts 204 No Content', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

		const result = await subscribeToHub({
			hubUrl: 'https://hub.example.com/hub',
			feedUrl: 'https://example.com/feed.xml',
			callbackUrl: 'https://diff.example.com/api/websub/1'
		});

		expect(result.secret).toBeTruthy();
		vi.unstubAllGlobals();
	});
});

describe('verifyHubSignature', () => {
	const secret = 'a'.repeat(64);
	const body = Buffer.from('<rss><channel><title>Feed</title></channel></rss>');
	const sign = (algo: string, key = secret) => `${algo}=${createHmac(algo, key).update(body).digest('hex')}`;

	it('accepts a valid sha256 signature', () => {
		expect(verifyHubSignature(body, sign('sha256'), secret)).toBe(true);
	});

	it('accepts a valid sha1 signature (legacy hubs)', () => {
		expect(verifyHubSignature(body, sign('sha1'), secret)).toBe(true);
	});

	it('rejects a missing signature header', () => {
		expect(verifyHubSignature(body, null, secret)).toBe(false);
	});

	it('rejects when no secret is stored for the feed', () => {
		expect(verifyHubSignature(body, sign('sha256'), null)).toBe(false);
	});

	it('rejects a signature made with the wrong secret', () => {
		expect(verifyHubSignature(body, sign('sha256', 'wrong'), secret)).toBe(false);
	});

	it('rejects a tampered body', () => {
		expect(verifyHubSignature(Buffer.from('tampered'), sign('sha256'), secret)).toBe(false);
	});

	it('rejects algorithms outside the WebSub allowlist', () => {
		expect(verifyHubSignature(body, sign('md5'), secret)).toBe(false);
		expect(verifyHubSignature(body, 'nonsense=abcd', secret)).toBe(false);
	});

	it('rejects malformed headers without throwing', () => {
		expect(verifyHubSignature(body, 'sha256', secret)).toBe(false);
		expect(verifyHubSignature(body, 'sha256=zz', secret)).toBe(false);
		expect(verifyHubSignature(body, '', secret)).toBe(false);
		expect(verifyHubSignature(body, `${sign('sha256')}zz`, secret)).toBe(false);
		expect(verifyHubSignature(body, `${sign('sha256')} junk`, secret)).toBe(false);
	});
});
