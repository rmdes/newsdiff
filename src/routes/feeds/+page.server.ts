import type { Actions, PageServerLoad } from './$types';
import { db } from '$lib/server/db';
import { feeds } from '$lib/server/db/schema';
import { eq } from 'drizzle-orm';
import { fail } from '@sveltejs/kit';
import { scheduleFeed, unscheduleFeed, isFeedStalled } from '$lib/server/workers/startup';

export const load: PageServerLoad = async () => {
	const allFeeds = await db.select().from(feeds).orderBy(feeds.createdAt);
	return { feeds: allFeeds.map((feed) => ({ ...feed, isStalled: isFeedStalled(feed) })) };
};

export const actions = {
	add: async ({ request }) => {
		const data = await request.formData();
		const url = data.get('url')?.toString().trim();
		const name = data.get('name')?.toString().trim();

		if (!url || !name) return fail(400, { error: 'URL and name are required' });
		if (name.length > 200) return fail(400, { error: 'Name too long (max 200 chars)' });
		if (url.length > 2048) return fail(400, { error: 'URL too long (max 2048 chars)' });

		let parsedUrl: URL;
		try { parsedUrl = new URL(url); } catch { return fail(400, { error: 'Invalid URL' }); }
		if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
			return fail(400, { error: 'Only HTTP and HTTPS URLs are allowed' });
		}

		const existing = await db.select().from(feeds).where(eq(feeds.url, url)).limit(1);
		if (existing.length > 0) return fail(400, { error: 'Feed already exists' });

		const [newFeed] = await db.insert(feeds).values({ url, name }).returning();
		await scheduleFeed(newFeed.id, newFeed.url, newFeed.checkInterval);
		return { success: true };
	},

	setFlag: async ({ request }) => {
		const data = await request.formData();
		const id = Number(data.get('id'));
		const field = data.get('field')?.toString();
		const value = data.get('value') === 'true';
		if (!Number.isInteger(id)) return fail(400, { error: 'Invalid feed id' });
		// Update exactly one allowlisted boolean column.
		if (field === 'syndicate') {
			await db.update(feeds).set({ syndicate: value }).where(eq(feeds.id, id));
		} else if (field === 'ignoreTitleChanges') {
			await db.update(feeds).set({ ignoreTitleChanges: value }).where(eq(feeds.id, id));
		} else {
			return fail(400, { error: 'Unknown setting' });
		}
		return { success: true };
	},

	toggle: async ({ request }) => {
		const data = await request.formData();
		const id = Number(data.get('id'));
		const isActive = data.get('isActive') === 'true';
		await db.update(feeds).set({ isActive }).where(eq(feeds.id, id));
		if (isActive) {
			const [feed] = await db.select().from(feeds).where(eq(feeds.id, id)).limit(1);
			if (feed) await scheduleFeed(feed.id, feed.url, feed.checkInterval);
		} else {
			await unscheduleFeed(id);
		}
		return { success: true };
	},

	remove: async ({ request }) => {
		const data = await request.formData();
		const id = Number(data.get('id'));
		await unscheduleFeed(id);
		await db.delete(feeds).where(eq(feeds.id, id));
		return { success: true };
	}
} satisfies Actions;
