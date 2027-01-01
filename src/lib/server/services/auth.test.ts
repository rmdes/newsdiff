import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the env vars before importing
beforeEach(() => {
	vi.stubEnv('CLOUDRON_OIDC_CLIENT_SECRET', 'test-secret-for-testing');
});

import { createSessionCookie, parseSessionCookie, clearSessionCookie, isOidcEnabled, isAllowedUser, signedInUser, safeReturnTo } from '../auth';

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

describe('OIDC with the operator’s own provider', () => {
	afterEach(() => vi.unstubAllEnvs());
	const ownProvider = (allowed?: string) => {
		vi.stubEnv('CLOUDRON_OIDC_ISSUER', '');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_ID', '');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_SECRET', '');
		vi.stubEnv('OIDC_ISSUER', 'https://id.example.com');
		vi.stubEnv('OIDC_CLIENT_ID', 'newsdiff');
		vi.stubEnv('OIDC_CLIENT_SECRET', 'own-secret');
		if (allowed !== undefined) vi.stubEnv('OIDC_ALLOWED_EMAILS', allowed);
	};

	it('is enabled by OIDC_ISSUER and OIDC_CLIENT_ID, and signs its cookies with the client secret', () => {
		ownProvider('ana@example.com');
		expect(isOidcEnabled()).toBe(true);
		const cookie = createSessionCookie({ email: 'ana@example.com', name: 'Ana' }).split(';')[0];
		expect(parseSessionCookie(cookie)?.email).toBe('ana@example.com');
	});

	it('admits nobody until the operator names who may sign in', () => {
		ownProvider();
		expect(isAllowedUser({ email: 'ana@example.com', emailVerified: true })).toBe(false);
	});

	it('admits the addresses listed, whatever their case, and nobody else', () => {
		ownProvider(' Ana@Example.com , ben@example.com');
		expect(isAllowedUser({ email: 'ana@example.com' })).toBe(true);
		expect(isAllowedUser({ email: 'BEN@example.com', emailVerified: true })).toBe(true);
		expect(isAllowedUser({ email: 'eve@example.com', emailVerified: true })).toBe(false);
		expect(isAllowedUser({ email: '' })).toBe(false);
	});

	it('does not admit a listed address the provider has not verified', () => {
		ownProvider('ana@example.com');
		expect(isAllowedUser({ email: 'ana@example.com', emailVerified: false })).toBe(false);
	});

	it('admits everyone the provider lets in when the list is "*"', () => {
		ownProvider('*');
		expect(isAllowedUser({ email: 'anyone@example.org', emailVerified: false })).toBe(true);
	});

	it('signs out at once someone taken off the list', () => {
		ownProvider('ana@example.com');
		const cookie = createSessionCookie({ email: 'ana@example.com', name: 'Ana' }).split(';')[0];
		expect(signedInUser(cookie)?.email).toBe('ana@example.com');
		vi.stubEnv('OIDC_ALLOWED_EMAILS', 'ben@example.com');
		expect(signedInUser(cookie)).toBeNull();
	});

	it('a session made while everyone was admitted does not pass for a verified address once a list is set', () => {
		ownProvider('*');
		const cookie = createSessionCookie({ email: 'ana@example.com', name: 'Someone', emailVerified: false }).split(';')[0];
		expect(signedInUser(cookie)?.email).toBe('ana@example.com');
		vi.stubEnv('OIDC_ALLOWED_EMAILS', 'ana@example.com');
		expect(signedInUser(cookie)).toBeNull();
	});

	it('a session does not outlive a change of provider, even with the same session secret', () => {
		ownProvider('*');
		vi.stubEnv('OIDC_SESSION_SECRET', 'kept-across-changes');
		const cookie = createSessionCookie({ email: 'ana@example.com', name: 'Ana' }).split(';')[0];
		expect(parseSessionCookie(cookie)).not.toBeNull();
		vi.stubEnv('OIDC_ISSUER', 'https://other.example.com');
		expect(parseSessionCookie(cookie)).toBeNull();
	});

	it('on Cloudron, Cloudron decides who may sign in: no list is needed, and its settings win', () => {
		ownProvider('ana@example.com');
		vi.stubEnv('CLOUDRON_OIDC_ISSUER', 'https://my.cloudron.example');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_ID', 'cid');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_SECRET', 'cloudron-secret');
		expect(isAllowedUser({ email: 'someone@else.example' })).toBe(true);
	});

	it('no session exists without OIDC', () => {
		vi.stubEnv('CLOUDRON_OIDC_ISSUER', '');
		vi.stubEnv('CLOUDRON_OIDC_CLIENT_ID', '');
		vi.stubEnv('OIDC_ISSUER', '');
		expect(signedInUser('newsdiff_session=x.y')).toBeNull();
		expect(isAllowedUser({ email: 'ana@example.com' })).toBe(false);
	});
});

describe('safeReturnTo', () => {
	const origin = 'https://diff.example.com';
	it('keeps a page of this site, with its query', () => {
		expect(safeReturnTo('/feeds/import?x=1', origin)).toBe('/feeds/import?x=1');
	});

	it('falls back to /feeds for anything that leads elsewhere', () => {
		for (const target of ['https://evil.example/', '//evil.example', '/\t/evil.example', '/\\evil.example', '/\n/evil.example', 'feeds', '', null, 42]) {
			expect(safeReturnTo(target, origin)).toBe('/feeds');
		}
	});
});

