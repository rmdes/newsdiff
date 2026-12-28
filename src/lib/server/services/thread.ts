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
	const root = own.find((p) => p.threadRootUri)?.threadRootUri ?? null;
	const parent = own.findLast((p) => p.postUri)?.postUri ?? root;
	return { root, parent };
}
