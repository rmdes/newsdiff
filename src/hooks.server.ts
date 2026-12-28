import { startWorkers } from '$lib/server/workers/startup';
import { checkAdminAccess, isAdminRoute } from '$lib/server/auth';
import { rateLimit, isRateLimited } from '$lib/server/rate-limit';
import { dev } from '$app/environment';
import { redirect, type Handle, type RequestEvent } from '@sveltejs/kit';

startWorkers().catch((err) => {
	console.error('Failed to start workers:', err);
});

const MAX_FAILED_LOGINS_PER_MINUTE = 10;

/** Returns a response when the request must not reach an admin page, else null. */
function guardAdmin(event: RequestEvent): Response | null {
	const access = checkAdminAccess(event.request.headers);

	if (access.status === 'login') {
		throw redirect(302, `/auth/login?returnTo=${encodeURIComponent(event.url.pathname)}`);
	}
	if (access.status === 'disabled') {
		// Local development has no auth configured; production never opens up.
		if (dev) return null;
		return new Response('Admin pages are disabled: set ADMIN_PASSWORD (or configure OIDC) and restart.', {
			status: 403
		});
	}
	if (access.status === 'challenge') return basicAuthChallenge();

	// Password attempts. An address that has used up its failures is refused
	// BEFORE the answer counts — otherwise a 429 would just mean "wrong, keep
	// guessing" and a correct guess would still get in. (Never trips under OIDC:
	// that mode produces no 'rejected' and so never fills the bucket.)
	const loginKey = `admin-login:${event.getClientAddress()}`;
	if (isRateLimited(loginKey, MAX_FAILED_LOGINS_PER_MINUTE)) {
		return new Response('Too many failed attempts. Try again in a minute.', { status: 429 });
	}
	if (access.status === 'rejected') {
		rateLimit(loginKey, MAX_FAILED_LOGINS_PER_MINUTE, 60_000);
		return basicAuthChallenge();
	}

	event.locals.user = access.user;
	return null;
}

function basicAuthChallenge(): Response {
	return new Response('Authentication required', {
		status: 401,
		headers: { 'WWW-Authenticate': 'Basic realm="NewsDiff admin", charset="UTF-8"' }
	});
}

export const handle: Handle = async ({ event, resolve }) => {
	if (isAdminRoute(event.route.id)) {
		const blocked = guardAdmin(event);
		if (blocked) return blocked;
	}

	const response = await resolve(event);

	// Security headers
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	response.headers.set('Content-Security-Policy',
		"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self';"
	);

	return response;
};
