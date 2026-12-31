import { createQueues } from './queues';
import { createFeedPollerWorker } from './feed-poller';
import { createSyndicatorWorker } from './syndicator';
import { db } from '../db';
import { feeds } from '../db/schema';
import { eq } from 'drizzle-orm';

let initialized = false;

// A feed is polled by a chain: each job schedules the next. One lost write to
// Redis ends the chain without an error, and the feed is never polled again.
// Re-registering revives a dead chain and keeps a live one on its schedule.
const RESCHEDULE_EVERY_MS = 10 * 60 * 1000;
// Finished jobs are kept only for inspection; without a limit they fill Redis.
export const JOB_RETENTION = { removeOnComplete: 100, removeOnFail: 500 };

const MIN_STALL_MS = 15 * 60 * 1000;

/**
 * True when an active feed has not been polled for well over its interval:
 * neither a success nor an error was recorded. A feed never polled yet is not stalled.
 */
export function isFeedStalled(
	feed: Pick<typeof feeds.$inferSelect, 'isActive' | 'checkInterval' | 'lastSuccessAt' | 'lastErrorAt'>,
	now: number = Date.now()
): boolean {
	if (!feed.isActive) return false;
	const lastPoll = Math.max(feed.lastSuccessAt?.getTime() ?? 0, feed.lastErrorAt?.getTime() ?? 0);
	if (lastPoll === 0) return false;
	return now - lastPoll > Math.max(3 * feed.checkInterval * 60 * 1000, MIN_STALL_MS);
}

function upsertFeedScheduler(feedId: number, feedUrl: string, checkInterval: number) {
	const { feedPollQueue } = createQueues();
	return feedPollQueue.upsertJobScheduler(
		`poll-feed-${feedId}`,
		{ every: checkInterval * 60 * 1000 },
		{ name: `poll-feed-${feedId}`, data: { feedId, feedUrl }, opts: JOB_RETENTION }
	);
}

/** Register the polling schedule of every active feed. One failure does not stop the others. */
export async function scheduleActiveFeeds(): Promise<number> {
	const activeFeeds = await db.select().from(feeds).where(eq(feeds.isActive, true));
	for (const feed of activeFeeds) {
		if (isFeedStalled(feed)) {
			console.warn(`Feed ${feed.id} (${feed.name}) has not been polled since ${feed.lastSuccessAt?.toISOString()}; scheduling it again`);
		}
		await upsertFeedScheduler(feed.id, feed.url, feed.checkInterval).catch((err) => {
			console.error(`Could not schedule feed ${feed.id} (${feed.name}): ${err.message || err}`);
		});
	}
	return activeFeeds.length;
}

export async function startWorkers() {
	if (initialized) return;
	initialized = true;

	createFeedPollerWorker();
	createSyndicatorWorker();

	// Set up first: a database that is not ready at boot must not leave the
	// feeds unscheduled until the next restart.
	setInterval(() => {
		scheduleActiveFeeds().catch((err) => console.error(`Rescheduling feeds failed: ${err.message || err}`));
	}, RESCHEDULE_EVERY_MS).unref();

	const count = await scheduleActiveFeeds();
	console.log(`Started feed poller with ${count} active feeds`);
}

export async function scheduleFeed(feedId: number, feedUrl: string, checkInterval: number) {
	await upsertFeedScheduler(feedId, feedUrl, checkInterval);
	// Also trigger an immediate poll
	const { feedPollQueue } = createQueues();
	await feedPollQueue.add(`poll-feed-${feedId}-immediate`, { feedId, feedUrl }, JOB_RETENTION);
}

export async function unscheduleFeed(feedId: number) {
	const { feedPollQueue } = createQueues();
	await feedPollQueue.removeJobScheduler(`poll-feed-${feedId}`);
}
