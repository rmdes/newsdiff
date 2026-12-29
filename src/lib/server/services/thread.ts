export interface ThreadPost {
	id: number;
	platform: string;
	postUri: string | null;
	threadRootUri: string | null;
}

/**
 * Find where the next post for an article goes on one platform: the thread's
 * root, and the post to reply to (the latest one that actually went out,
 * else the root). Both null means the article has no thread there yet.
 */
export function resolveThread(posts: ThreadPost[], platform: string): { root: string | null; parent: string | null } {
	const own = posts.filter((p) => p.platform === platform).sort((a, b) => a.id - b.id);
	const anyRoot = own.findLast((p) => p.threadRootUri)?.threadRootUri ?? null;

	// Root and parent must come from the SAME row: older data can hold two
	// threads for one article, and mixing them yields an invalid reply ref.
	const latestPosted = own.findLast((p) => p.postUri);
	if (latestPosted) return { root: latestPosted.threadRootUri ?? anyRoot, parent: latestPosted.postUri };

	// Nothing posted yet — at most a root recorded by a failed reply.
	return { root: anyRoot, parent: anyRoot };
}
