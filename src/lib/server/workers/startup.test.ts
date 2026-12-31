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

import { scheduleActiveFeeds, JOB_RETENTION } from './startup';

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
