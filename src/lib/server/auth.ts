import * as client from 'openid-client';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

let config: client.Configuration | null = null;
let configPromise: Promise<client.Configuration> | null = null;

const CALLBACK_PATH = '/auth/callback';
const COOKIE_NAME = 'newsdiff_session';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

/**
 * Sign-in through an OpenID Connect provider, when one is configured.
 *  - Cloudron: the oidc addon injects CLOUDRON_OIDC_*, and Cloudron decides who
 *    may sign in to the app.
 *  - Anywhere else: OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, plus
 *    OIDC_ALLOWED_EMAILS. A provider such as Google signs in anyone, so nobody
 *    is an admin until the operator names them ("*" for everyone the provider lets in).
 */
interface OidcSettings {
	issuer: string;
	clientId: string;
	clientSecret: string | undefined;
	/** Lower-cased addresses, or '*'. null: the provider itself decides (Cloudron). */
	allowedEmails: string[] | null;
}

function oidcSettings(): OidcSettings | null {
	const env = process.env;
	if (env.CLOUDRON_OIDC_ISSUER && env.CLOUDRON_OIDC_CLIENT_ID) {
		return { issuer: env.CLOUDRON_OIDC_ISSUER, clientId: env.CLOUDRON_OIDC_CLIENT_ID, clientSecret: env.CLOUDRON_OIDC_CLIENT_SECRET, allowedEmails: null };
	}
	if (env.OIDC_ISSUER && env.OIDC_CLIENT_ID) {
		const allowedEmails = (env.OIDC_ALLOWED_EMAILS ?? '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean);
		return { issuer: env.OIDC_ISSUER, clientId: env.OIDC_CLIENT_ID, clientSecret: env.OIDC_CLIENT_SECRET, allowedEmails };
	}
	return null;
}

function getSecret(): string {
	const secret = process.env.OIDC_SESSION_SECRET || oidcSettings()?.clientSecret;
	if (!secret) {
		throw new Error('FATAL: No session secret configured. Set OIDC_SESSION_SECRET or the OIDC client secret.');
	}
	return secret;
}

export function isOidcEnabled(): boolean {
	return oidcSettings() !== null;
}

/** May this signed-in person use the admin pages? */
export function isAllowedUser(user: { email: string; emailVerified?: boolean }): boolean {
	const allowed = oidcSettings()?.allowedEmails;
	if (allowed === undefined) return false;
	if (allowed === null || allowed.includes('*')) return true;
	// An address the provider has not verified proves nothing about who holds it.
	return user.emailVerified !== false && user.email !== '' && allowed.includes(user.email.toLowerCase());
}

export async function getOidcConfig(): Promise<client.Configuration> {
	if (config) return config;
	if (configPromise) return configPromise;

	const settings = oidcSettings();
	if (!settings) throw new Error('OIDC is not configured');
	configPromise = client.discovery(new URL(settings.issuer), settings.clientId, settings.clientSecret).then(
		(found) => (config = found),
		(err) => {
			configPromise = null; // a provider that was down at first is tried again
			throw err;
		}
	);
	return configPromise;
}

export function getRedirectUri(origin: string): string {
	return `${origin}${CALLBACK_PATH}`;
}

export async function buildLoginUrl(origin: string): Promise<{ url: string; codeVerifier: string; state: string }> {
	const oidcConfig = await getOidcConfig();
	const codeVerifier = client.randomPKCECodeVerifier();
	const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
	const state = client.randomState();

	const redirectTo = client.buildAuthorizationUrl(oidcConfig, {
		redirect_uri: getRedirectUri(origin),
		scope: 'openid profile email',
		code_challenge: codeChallenge,
		code_challenge_method: 'S256',
		state
	});

	return { url: redirectTo.href, codeVerifier, state };
}

export async function handleCallback(currentUrl: URL, codeVerifier: string, expectedState: string): Promise<{ email: string; name: string; emailVerified?: boolean }> {
	const oidcConfig = await getOidcConfig();
	const tokens = await client.authorizationCodeGrant(oidcConfig, currentUrl, { pkceCodeVerifier: codeVerifier, expectedState });

	let claims: Record<string, unknown> = tokens.claims() ?? {};
	// Some providers give the address only from their userinfo endpoint.
	if (!claims.email && tokens.access_token && typeof claims.sub === 'string') {
		claims = { ...claims, ...(await client.fetchUserInfo(oidcConfig, tokens.access_token, claims.sub)) };
	}
	const verified = claims.email_verified;
	return {
		email: typeof claims.email === 'string' ? claims.email : '',
		name: [claims.name, claims.preferred_username].find((value): value is string => typeof value === 'string' && value !== '') ?? '',
		// Absent stays unknown; anything else counts only when it says true.
		emailVerified: verified === undefined || verified === null ? undefined : verified === true || verified === 'true'
	};
}

/** Where to go after signing in: a page of this site, whatever was asked for. */
export function safeReturnTo(returnTo: unknown, origin: string): string {
	const fallback = '/feeds';
	if (typeof returnTo !== 'string' || !returnTo.startsWith('/')) return fallback;
	try {
		// Parsed as a browser will: "/\t/evil.example" reads as "//evil.example".
		const target = new URL(returnTo, origin);
		return target.origin === origin ? `${target.pathname}${target.search}` : fallback;
	} catch {
		return fallback;
	}
}

// Simple signed session cookie. The signature covers the provider and client
// too: a session does not outlive a change of provider or of sign-in mode.
function sign(payload: string): string {
	const settings = oidcSettings();
	return createHmac('sha256', getSecret()).update(`${settings?.issuer}\n${settings?.clientId}\n${payload}`).digest('base64url');
}

type SessionUser = { email: string; name: string; emailVerified?: boolean };

export function createSessionCookie(userData: SessionUser): string {
	const payload = JSON.stringify({ ...userData, iat: Date.now() });
	const value = `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
	return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}; Secure`;
}

export function clearSessionCookie(): string {
	return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`;
}

export function parseSessionCookie(cookieHeader: string | null): SessionUser | null {
	if (!cookieHeader) return null;

	const match = cookieHeader.split(';').map(c => c.trim()).find(c => c.startsWith(`${COOKIE_NAME}=`));
	if (!match) return null;

	const value = match.slice(COOKIE_NAME.length + 1);
	const [payloadB64, signature] = value.split('.');
	if (!payloadB64 || !signature) return null;

	const payload = Buffer.from(payloadB64, 'base64url').toString();
	const expectedSig = sign(payload);

	const sigBuf = Buffer.from(signature, 'base64url');
	const expectedBuf = Buffer.from(expectedSig, 'base64url');
	if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) return null;

	try {
		const data = JSON.parse(payload);
		// Check expiry (7 days)
		if (Date.now() - data.iat > COOKIE_MAX_AGE * 1000) return null;
		return { email: data.email, name: data.name, emailVerified: data.emailVerified };
	} catch {
		return null;
	}
}

/** The signed-in admin, or null. Someone taken off the list is out at once, whatever their cookie says. */
export function signedInUser(cookieHeader: string | null): { email: string; name: string } | null {
	if (!isOidcEnabled()) return null;
	const user = parseSessionCookie(cookieHeader);
	return user && isAllowedUser(user) ? { email: user.email, name: user.name } : null;
}

/**
 * Who may use the admin pages (/feeds, /bot/profile). Two modes:
 *  - OIDC session cookie, on Cloudron or with the operator's own provider.
 *  - Otherwise HTTP Basic auth against ADMIN_PASSWORD (any username). Serve
 *    it over HTTPS.
 * With neither configured the admin pages are disabled, never open.
 */
const ADMIN_ROUTES = ['/feeds', '/bot/profile'];

/**
 * Is this an admin route? Takes the RESOLVED route id (event.route.id), never
 * the raw URL path: the router decodes percent-escapes, so "/%66eeds" reaches
 * /feeds while a check on the raw path would wave it through.
 */
export function isAdminRoute(routeId: string | null): boolean {
	return routeId !== null && ADMIN_ROUTES.some((route) => routeId === route || routeId.startsWith(`${route}/`));
}

export type AdminAccess =
	| { status: 'granted'; user?: { email: string; name: string } }
	| { status: 'login' } // OIDC: redirect to the login flow
	| { status: 'challenge' } // password: no credentials sent yet
	| { status: 'rejected' } // password: wrong or malformed credentials
	| { status: 'disabled' };

export function checkAdminAccess(headers: Headers): AdminAccess {
	if (isOidcEnabled()) {
		const user = signedInUser(headers.get('cookie'));
		return user ? { status: 'granted', user } : { status: 'login' };
	}

	const adminPassword = process.env.ADMIN_PASSWORD;
	if (!adminPassword) return { status: 'disabled' };

	const authorization = headers.get('authorization');
	if (!authorization) return { status: 'challenge' };

	const [scheme, encoded] = authorization.split(' ');
	if (scheme?.toLowerCase() !== 'basic' || !encoded) return { status: 'rejected' };
	const credentials = Buffer.from(encoded, 'base64').toString('utf8');
	const separator = credentials.indexOf(':');
	if (separator === -1) return { status: 'rejected' };

	// Hash both sides so the comparison is constant-time whatever their lengths.
	const digest = (value: string) => createHash('sha256').update(value).digest();
	const matches = timingSafeEqual(digest(credentials.slice(separator + 1)), digest(adminPassword));
	return matches ? { status: 'granted' } : { status: 'rejected' };
}
