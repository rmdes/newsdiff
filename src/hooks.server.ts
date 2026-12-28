import { startWorkers } from '$lib/server/workers/startup';
import { checkAdminAccess } from '$lib/server/auth';
import { rateLimit } from '$lib/server/rate-limit';
import { dev } from '$app/environment';
import { redirect, type Handle, type RequestEvent } from '@sveltejs/kit';

startWorkers().catch((err) => {
	console.error('Failed to start workers:', err);
});

const PROTECTED_PATHS = ['/feeds', '/bot/profile'];
const MAX_FAILED_LOGINS_PER_MINUTE = 10;

/** Returns a response when the request must not reach an admin page, else null. */
function guardAdmin(event: RequestEvent): Response | null {
	const access = checkAdminAccess(event.request.headers);

	switch (access.status) {
		case 'granted':
			event.locals.user = access.user;
			return null;
		case 'login':
			throw redirect(302, `/auth/login?returnTo=${encodeURIComponent(event.url.pathname)}`);
		case 'disabled':
			// Local development has no auth configured; production never opens up.
			if (dev) return null;
			return new Response(
				'Admin pages are disabled: set ADMIN_PASSWORD (or configure OIDC) and restart.',
				{ status: 403 }
			);
		case 'rejected':
			if (!rateLimit(`admin-login:${event.getClientAddress()}`, MAX_FAILED_LOGINS_PER_MINUTE, 60_000)) {
				return new Response('Too many failed attempts. Try again in a minute.', { status: 429 });
			}
		// falls through — ask again
		case 'challenge':
			return new Response('Authentication required', {
				status: 401,
				headers: { 'WWW-Authenticate': 'Basic realm="NewsDiff admin", charset="UTF-8"' }
			});
	}
}

export const handle: Handle = async ({ event, resolve }) => {
	if (PROTECTED_PATHS.some(p => event.url.pathname.startsWith(p))) {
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
