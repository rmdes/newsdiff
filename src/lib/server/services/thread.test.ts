import { describe, it, expect } from 'vitest';
import { resolveThread } from './thread';

const post = (id: number, platform: string, postUri: string | null, threadRootUri: string | null) => ({
	id, platform, postUri, threadRootUri
});

describe('resolveThread', () => {
	it('returns nothing for an article with no posts on the platform', () => {
		expect(resolveThread([post(1, 'activitypub', 'ap1', 'ap1')], 'bluesky')).toEqual({ root: null, parent: null });
	});

	it('replies to the most recent successful post, whatever order rows arrive in', () => {
		const posts = [post(3, 'bluesky', 'c', 'a'), post(1, 'bluesky', 'a', 'a'), post(2, 'bluesky', 'b', 'a')];
		expect(resolveThread(posts, 'bluesky')).toEqual({ root: 'a', parent: 'c' });
	});

	it('skips failed posts (no postUri) when picking the parent', () => {
		const posts = [post(1, 'bluesky', 'a', 'a'), post(2, 'bluesky', null, null)];
		expect(resolveThread(posts, 'bluesky')).toEqual({ root: 'a', parent: 'a' });
	});

	it('falls back to the root when only a failed post recorded the thread', () => {
		// Root post went out, the reply failed: the next diff must reuse that root.
		const posts = [post(1, 'bluesky', null, 'root')];
		expect(resolveThread(posts, 'bluesky')).toEqual({ root: 'root', parent: 'root' });
	});

	it('keeps platforms separate', () => {
		const posts = [post(1, 'bluesky', 'b1', 'b1'), post(2, 'activitypub', 'ap1', 'ap1')];
		expect(resolveThread(posts, 'activitypub')).toEqual({ root: 'ap1', parent: 'ap1' });
	});

	it('takes root and parent from the same thread when old data holds two threads', () => {
		// Legacy rows: after a failed post, the old code started a second thread.
		const posts = [post(1, 'bluesky', 'a1', 'rootA'), post(2, 'bluesky', null, null), post(3, 'bluesky', 'b1', 'b1')];
		expect(resolveThread(posts, 'bluesky')).toEqual({ root: 'b1', parent: 'b1' });
	});
});
