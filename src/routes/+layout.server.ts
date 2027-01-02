import type { LayoutServerLoad } from './$types';
import { signedInUser } from '$lib/server/auth';

export const load: LayoutServerLoad = ({ request }) => {
	const origin = process.env.BOT_ORIGIN || process.env.ORIGIN || '';
	const username = process.env.BOT_USERNAME || 'bot';
	const host = origin ? new URL(origin).host : '';
	const botHandle = host ? `@${username}@${host}` : '';
	const botActorUrl = host ? `${origin}/ap/actor/${username}` : '';

	const bskyHandle = process.env.BLUESKY_HANDLE || '';
	const bskyProfileUrl = bskyHandle ? `https://bsky.app/profile/${bskyHandle}` : '';

	// Shown in the header with a sign-out button. Password mode has no session to end.
	const user = signedInUser(request.headers.get('cookie'));

	return { botHandle, botActorUrl, bskyHandle, bskyProfileUrl, user };
};
