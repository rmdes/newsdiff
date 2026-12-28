import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the env vars before importing
beforeEach(() => {
	vi.stubEnv('CLOUDRON_OIDC_CLIENT_SECRET', 'test-secret-for-testing');
});

import { createSessionCookie, parseSessionCookie, clearSessionCookie, isOidcEnabled } from '../auth';

describe('isOidcEnabled', () => {
	it('returns false when env vars are not set', () => {
		vi.stubEnv('CLOUDRON_OIDC_ISSUER', '');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_ID', '');
		expect(isOidcEnabled()).toBe(false);
	});

	it('returns true when both env vars are set', () => {
		vi.stubEnv('CLOUDRON_OIDC_ISSUER', 'https://auth.example.com');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_ID', 'client-123');
		expect(isOidcEnabled()).toBe(true);
	});
});

describe('session cookies', () => {
	it('creates and parses a valid session cookie', () => {
		const cookie = createSessionCookie({ email: 'test@example.com', name: 'Test User' });
		expect(cookie).toContain('newsdiff_session=');
		expect(cookie).toContain('HttpOnly');
		expect(cookie).toContain('SameSite=Lax');
		expect(cookie).toContain('Secure');

		const parsed = parseSessionCookie(cookie);
		expect(parsed).not.toBeNull();
		expect(parsed!.email).toBe('test@example.com');
		expect(parsed!.name).toBe('Test User');
	});

	it('returns null for missing cookie', () => {
		expect(parseSessionCookie(null)).toBeNull();
		expect(parseSessionCookie('')).toBeNull();
	});

	it('returns null for tampered cookie', () => {
		const cookie = createSessionCookie({ email: 'test@example.com', name: 'Test' });
		const tampered = cookie.replace(/\.[^;]+/, '.TAMPERED_SIGNATURE');
		expect(parseSessionCookie(tampered)).toBeNull();
	});

	it('returns null for expired cookie', () => {
		// Create a cookie with a very old iat
		const { createHmac } = require('node:crypto');
		const payload = JSON.stringify({ email: 'old@test.com', name: 'Old', iat: Date.now() - (8 * 24 * 60 * 60 * 1000) }); // 8 days ago
		const sig = createHmac('sha256', 'test-secret-for-testing').update(payload).digest('base64url');
		const value = `${Buffer.from(payload).toString('base64url')}.${sig}`;
		const cookie = `newsdiff_session=${value}`;
		expect(parseSessionCookie(cookie)).toBeNull();
	});

	it('clearSessionCookie sets Max-Age=0', () => {
		const clear = clearSessionCookie();
		expect(clear).toContain('Max-Age=0');
		expect(clear).toContain('newsdiff_session=');
	});
});

describe('checkAdminAccess', () => {
	const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
	const headers = (init: Record<string, string> = {}) => new Headers(init);

	afterEach(() => vi.unstubAllEnvs());

	function noOidc() {
		vi.stubEnv('CLOUDRON_OIDC_ISSUER', '');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_ID', '');
	}

	it('is disabled when neither OIDC nor ADMIN_PASSWORD is configured', async () => {
		const { checkAdminAccess } = await import('../auth');
		noOidc();
		vi.stubEnv('ADMIN_PASSWORD', '');
		expect(checkAdminAccess(headers()).status).toBe('disabled');
		expect(checkAdminAccess(headers({ authorization: basic('admin', '') })).status).toBe('disabled');
	});

	it('password mode: challenges without credentials', async () => {
		const { checkAdminAccess } = await import('../auth');
		noOidc();
		vi.stubEnv('ADMIN_PASSWORD', 'correct horse');
		expect(checkAdminAccess(headers()).status).toBe('challenge');
	});

	it('password mode: grants the right password, rejects wrong or malformed ones', async () => {
		const { checkAdminAccess } = await import('../auth');
		noOidc();
		vi.stubEnv('ADMIN_PASSWORD', 'correct horse: battery');
		expect(checkAdminAccess(headers({ authorization: basic('admin', 'correct horse: battery') })).status).toBe('granted');
		expect(checkAdminAccess(headers({ authorization: basic('admin', 'wrong') })).status).toBe('rejected');
		expect(checkAdminAccess(headers({ authorization: basic('admin', 'correct horse: batter') })).status).toBe('rejected');
		expect(checkAdminAccess(headers({ authorization: 'Basic !!!not-base64' })).status).toBe('rejected');
		expect(checkAdminAccess(headers({ authorization: 'Bearer correct horse: battery' })).status).toBe('rejected');
		expect(checkAdminAccess(headers({ authorization: `Basic ${Buffer.from('no-colon').toString('base64')}` })).status).toBe('rejected');
	});

	it('OIDC mode: a valid session is granted, anything else is sent to login', async () => {
		const { checkAdminAccess, createSessionCookie } = await import('../auth');
		vi.stubEnv('CLOUDRON_OIDC_ISSUER', 'https://my.example');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_ID', 'cid');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_SECRET', 'secret');
		vi.stubEnv('ADMIN_PASSWORD', 'pw');

		const cookie = createSessionCookie({ email: 'a@b.c', name: 'A' }).split(';')[0];
		const granted = checkAdminAccess(headers({ cookie }));
		expect(granted).toEqual({ status: 'granted', user: { email: 'a@b.c', name: 'A' } });

		expect(checkAdminAccess(headers()).status).toBe('login');
		// The password is not a back door around OIDC
		expect(checkAdminAccess(headers({ authorization: basic('admin', 'pw') })).status).toBe('login');
	});
});

describe('isAdminRoute', () => {
	it('matches admin routes by resolved route id', async () => {
		const { isAdminRoute } = await import('../auth');
		expect(isAdminRoute('/feeds')).toBe(true);
		expect(isAdminRoute('/feeds/import')).toBe(true);
		expect(isAdminRoute('/bot/profile')).toBe(true);
	});

	it('does not match public routes that merely share a prefix', async () => {
		const { isAdminRoute } = await import('../auth');
		expect(isAdminRoute('/feed/[feedId]/atom.xml')).toBe(false);
		expect(isAdminRoute('/bot-images/[...path]')).toBe(false);
		expect(isAdminRoute('/')).toBe(false);
		expect(isAdminRoute(null)).toBe(false);
	});
});
