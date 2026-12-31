import { describe, it, expect, vi } from 'vitest';

const upsertJobScheduler = vi.fn();
vi.mock('./queues', () => ({ createQueues: () => ({ feedPollQueue: { upsertJobScheduler } }) }));
vi.mock('./feed-poller', () => ({ createFeedPollerWorker: vi.fn() }));
vi.mock('./syndicator', () => ({ createSyndicatorWorker: vi.fn() }));
vi.mock('../db', () => ({
	db: {
		select: () => ({
			from: () => ({
				where: async () => [
					{ id: 1, name: 'A', url: 'https://a.example/feed', checkInterval: 5 },
					{ id: 2, name: 'B', url: 'https://b.example/feed', checkInterval: 15 }
				]
			})
		})
	}
}));

import { scheduleActiveFeeds, isFeedStalled, JOB_RETENTION } from './startup';

describe('scheduleActiveFeeds', () => {
	it('registers every active feed, with a limit on kept jobs, even when one fails', async () => {
		upsertJobScheduler.mockRejectedValueOnce(new Error('OOM command not allowed')).mockResolvedValue(undefined);
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

		expect(await scheduleActiveFeeds()).toBe(2);

		expect(upsertJobScheduler).toHaveBeenCalledTimes(2);
		expect(upsertJobScheduler).toHaveBeenLastCalledWith(
			'poll-feed-2',
			{ every: 15 * 60 * 1000 },
			{ name: 'poll-feed-2', data: { feedId: 2, feedUrl: 'https://b.example/feed' }, opts: JOB_RETENTION }
		);
		expect(errors).toHaveBeenCalledOnce();
		errors.mockRestore();
	});
});

describe('isFeedStalled', () => {
	const now = Date.parse('2026-12-31T12:00:00Z');
	const ago = (minutes: number) => new Date(now - minutes * 60 * 1000);
	const feed = { isActive: true, checkInterval: 5, lastSuccessAt: ago(4), lastErrorAt: null };

	it('is false for a feed polled on time, a paused feed and a feed never polled', () => {
		expect(isFeedStalled(feed, now)).toBe(false);
		expect(isFeedStalled({ ...feed, isActive: false, lastSuccessAt: ago(9000) }, now)).toBe(false);
		expect(isFeedStalled({ ...feed, lastSuccessAt: null }, now)).toBe(false);
	});

	it('is true once nothing has run for three intervals, and at least 15 minutes', () => {
		expect(isFeedStalled({ ...feed, lastSuccessAt: ago(14) }, now)).toBe(false);
		expect(isFeedStalled({ ...feed, lastSuccessAt: ago(16) }, now)).toBe(true);
		expect(isFeedStalled({ ...feed, checkInterval: 60, lastSuccessAt: ago(170) }, now)).toBe(false);
	});

	it('counts a recorded error as a poll: a failing feed is not a stalled one', () => {
		expect(isFeedStalled({ ...feed, lastSuccessAt: ago(9000), lastErrorAt: ago(3) }, now)).toBe(false);
	});
});

