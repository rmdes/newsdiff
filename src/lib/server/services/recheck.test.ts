import { describe, it, expect } from 'vitest';
import { parseWindowDays, QUIET_CATCH_UP_MS } from './recheck';

describe('parseWindowDays', () => {
	it('defaults to 30 days when unset or empty', () => {
		expect(parseWindowDays(undefined)).toBe(30);
		expect(parseWindowDays('')).toBe(30);
	});

	it('accepts a custom window, and 0 to disable', () => {
		expect(parseWindowDays('7')).toBe(7);
		expect(parseWindowDays('0')).toBe(0);
	});

	it('falls back to the default on nonsense', () => {
		expect(parseWindowDays('soon')).toBe(30);
		expect(parseWindowDays('-3')).toBe(30);
	});
});

describe('QUIET_CATCH_UP_MS', () => {
	it('is longer than the slowest re-check tier (3 days), so routine re-checks still post', () => {
		expect(QUIET_CATCH_UP_MS).toBeGreaterThan(3 * 24 * 60 * 60 * 1000);
	});
});
