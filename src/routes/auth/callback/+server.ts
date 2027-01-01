import type { RequestHandler } from './$types';
import { redirect } from '@sveltejs/kit';
import { handleCallback, createSessionCookie, isAllowedUser, isOidcEnabled } from '$lib/server/auth';

/** What /auth/login left in this browser, or null. */
function pendingLogin(raw: string | undefined): { codeVerifier: string; state: string; returnTo: string } | null {
	try {
		const { codeVerifier, state, returnTo } = JSON.parse(raw ?? '');
		if (typeof codeVerifier !== 'string' || typeof state !== 'string') return null;
		// Only a path on this site.
		const isLocalPath = typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//') && !returnTo.includes('\\');
		return { codeVerifier, state, returnTo: isLocalPath ? returnTo : '/feeds' };
	} catch {
		return null;
	}
}

export const GET: RequestHandler = async ({ url, cookies }) => {
	if (!isOidcEnabled()) {
		throw redirect(302, '/feeds');
	}

	const pending = pendingLogin(cookies.get('oidc_login'));
	cookies.delete('oidc_login', { path: '/auth' });
	if (!pending) {
		throw redirect(302, '/auth/login');
	}

	let user: Awaited<ReturnType<typeof handleCallback>>;
	try {
		user = await handleCallback(url, pending.codeVerifier, pending.state);
	} catch (err) {
		console.error('OIDC callback error:', err);
		// Not back to the login: a provider that keeps failing would loop.
		return new Response('Sign-in failed. Go back and try again.', { status: 400 });
	}

	if (!isAllowedUser(user)) {
		console.warn(`OIDC sign-in refused for ${user.email || '(no email)'}: not in OIDC_ALLOWED_EMAILS`);
		return new Response('This account may not manage this NewsDiff. Ask its operator to add your address to OIDC_ALLOWED_EMAILS.', { status: 403 });
	}

	// Set session cookie via headers (SvelteKit cookies.set doesn't support all options)
	return new Response(null, {
		status: 302,
		headers: { Location: pending.returnTo, 'Set-Cookie': createSessionCookie({ email: user.email, name: user.name }) }
	});
};
