import type { RequestHandler } from './$types';
import { clearSessionCookie } from '$lib/server/auth';

// POST only: a link on another site must not be able to sign an admin out.
export const POST: RequestHandler = async () => {
	return new Response(null, {
		status: 303,
		headers: { Location: '/', 'Set-Cookie': clearSessionCookie() }
	});
};
