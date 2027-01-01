import type { RequestHandler } from './$types';
import { redirect } from '@sveltejs/kit';
import { buildLoginUrl, isOidcEnabled } from '$lib/server/auth';

const LOGIN_COOKIE_SECONDS = 300;

export const GET: RequestHandler = async ({ url, cookies }) => {
	if (!isOidcEnabled()) {
		throw redirect(302, '/feeds');
	}

	const returnTo = url.searchParams.get('returnTo') || '/feeds';
	const { url: loginUrl, codeVerifier, state } = await buildLoginUrl(url.origin);

	// What the callback must see again, kept in this browser only.
	cookies.set('oidc_login', JSON.stringify({ codeVerifier, state, returnTo }), {
		path: '/auth',
		httpOnly: true,
		sameSite: 'lax',
		secure: true,
		maxAge: LOGIN_COOKIE_SECONDS
	});

	throw redirect(302, loginUrl);
};
