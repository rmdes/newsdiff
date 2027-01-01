import { describe, it, expect } from 'vitest';
import { liveEntriesOf, entriesMovedOut } from './live-entries';

const page = (updates: object[], wrap = (blog: object) => blog as unknown) =>
	`<html><head><script type="application/ld+json">${JSON.stringify(wrap({ '@type': 'LiveBlogPosting', headline: 'Blog', liveBlogUpdate: updates }))}</script></head><body></body></html>`;
const entry = (key: string) => ({ key, text: `Entry ${key}` });

describe('liveEntriesOf', () => {
	it('reads the entries a page declares, in order, keyed by their own address', () => {
		const html = page([
			{ '@type': 'BlogPosting', url: 'https://n.example/live#b2', headline: 'Second', articleBody: 'Later  text.' },
			{ '@type': 'BlogPosting', url: 'https://n.example/live#b1', headline: 'First', articleBody: 'Earlier text.' }
		]);
		expect(liveEntriesOf(html)).toEqual([
			{ key: 'https://n.example/live#b2', text: 'Second\nLater text.' },
			{ key: 'https://n.example/live#b1', text: 'First\nEarlier text.' }
		]);
	});

	it('finds the list inside a @graph and keeps only the start of a long body', () => {
		const html = page([{ '@id': 'abc', articleBody: 'x'.repeat(5000) }], (blog) => ({ '@graph': [{ '@type': 'WebPage' }, blog] }));
		const [only] = liveEntriesOf(html);
		expect(only.key).toBe('abc');
		expect(only.text).toHaveLength(600);
	});

	it('keys entries by their date when they share the blog’s address or have none, so a headline edit keeps the key', () => {
		const shared = page([
			{ url: 'https://n.example/live', datePublished: '2026-12-31T10:00:00Z', headline: 'B' },
			{ url: 'https://n.example/live', datePublished: '2026-12-31T09:00:00Z', headline: 'A' }
		]);
		expect(liveEntriesOf(shared).map((e) => e.key)).toEqual(['2026-12-31T10:00:00Z', '2026-12-31T09:00:00Z']);
		expect(liveEntriesOf(page([{ datePublished: '2026-12-31T10:00:00Z', articleBody: '&quot;Insieme&quot; &#39;ora&#39;' }]))).toEqual([{ key: '2026-12-31T10:00:00Z', text: '"Insieme" \'ora\'' }]);
	});

	it('gives no list when entries cannot be told apart, when there is none, or when the metadata is broken', () => {
		expect(liveEntriesOf(page([{ articleBody: 'one' }, { articleBody: 'two' }]))).toEqual([]);
		expect(liveEntriesOf(page([{ datePublished: '2026-12-31', articleBody: 'one' }, { datePublished: '2026-12-31', articleBody: 'two' }]))).toEqual([]);
		expect(liveEntriesOf('<html><script type="application/ld+json">{"@type":"NewsArticle"}</script></html>')).toEqual([]);
		expect(liveEntriesOf('<html><script type="application/ld+json">{"liveBlogUpdate": [</script></html>')).toEqual([]);
	});

	it('gives no list rather than a list cut short', () => {
		expect(liveEntriesOf(page(Array.from({ length: 301 }, (_, i) => ({ '@id': `e${i}`, articleBody: 'x' }))))).toEqual([]);
	});

	it('never throws on a bad character reference, and keeps nothing the database would refuse', () => {
		const [only] = liveEntriesOf(page([{ '@id': 'a', headline: 'Bad &#99999999; ref &#0; here', articleBody: 'x'.repeat(590) + '😀😀😀😀😀😀' }]));
		expect(only.text).toContain('&#99999999;');
		expect(liveEntriesOf(page([{ '@id': 'a', articleBody: 'It&#x27;s &#X2019; here' }]))[0].text).toBe('It\'s \u2019 here');
		expect(only.text).not.toContain('\0');
		expect(only.text.isWellFormed()).toBe(true);
	});
});

describe('entriesMovedOut', () => {
	const old = ['e5', 'e4', 'e3', 'e2', 'e1'].map(entry);
	const keys = (next: string[]) => entriesMovedOut(old, next.map(entry)).movedOut.map((e) => e.key);

	it('names the oldest entries that left as new ones arrived, and those that stayed', () => {
		const result = entriesMovedOut(old, ['e7', 'e6', 'e5', 'e4', 'e3'].map(entry));
		expect(result.movedOut.map((e) => e.key)).toEqual(['e2', 'e1']);
		expect(result.stayed.map((e) => e.key)).toEqual(['e5', 'e4', 'e3']);
	});

	it('names none when an entry was removed from the middle of the page', () => {
		expect(keys(['e6', 'e5', 'e4', 'e2', 'e1'])).toEqual([]);
		expect(keys(['e6', 'e5', 'e3', 'e1'])).toEqual([]);
	});

	it('names none when the page did not grow, when nothing stayed, or when a list is missing', () => {
		expect(keys(['e5', 'e4', 'e3'])).toEqual([]);
		expect(keys(['e9', 'e8'])).toEqual([]);
		expect(keys(['e6', 'e5', 'e4', 'e3', 'e2', 'e1'])).toEqual([]);
		expect(entriesMovedOut(null, old).movedOut).toEqual([]);
		expect(entriesMovedOut(old, []).movedOut).toEqual([]);
	});

	it('names none for a list kept oldest first, where the last entry is the newest and its loss a retraction', () => {
		expect(entriesMovedOut(['c', 'a', 'x'].map(entry), ['c', 'a', 'n'].map(entry)).movedOut).toEqual([]);
	});

	it('names none when the entries that stayed changed order', () => {
		expect(keys(['e6', 'e4', 'e5', 'e3'])).toEqual([]);
	});
});
