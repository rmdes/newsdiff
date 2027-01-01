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
			{ key: 'https://n.example/live#b2', text: 'Second Later text.' },
			{ key: 'https://n.example/live#b1', text: 'First Earlier text.' }
		]);
	});

	it('finds the list inside a @graph and keeps only the start of a long body', () => {
		const html = page([{ '@id': 'abc', articleBody: 'x'.repeat(5000) }], (blog) => ({ '@graph': [{ '@type': 'WebPage' }, blog] }));
		const [only] = liveEntriesOf(html);
		expect(only.key).toBe('abc');
		expect(only.text).toHaveLength(600);
	});

	it('keys entries by date and headline when they share the blog’s address or have none', () => {
		const shared = page([
			{ url: 'https://n.example/live', datePublished: '2026-12-31T10:00:00Z', headline: 'B' },
			{ url: 'https://n.example/live', datePublished: '2026-12-31T09:00:00Z', headline: 'A' }
		]);
		expect(liveEntriesOf(shared).map((e) => e.key)).toEqual(['2026-12-31T10:00:00Z|B', '2026-12-31T09:00:00Z|A']);
		expect(liveEntriesOf(page([{ datePublished: '2026-12-31T10:00:00Z', articleBody: '&quot;Insieme&quot; &#39;ora&#39;' }]))).toEqual([{ key: '2026-12-31T10:00:00Z|', text: '"Insieme" \'ora\'' }]);
	});

	it('gives no list when entries cannot be told apart, when there is none, or when the metadata is broken', () => {
		expect(liveEntriesOf(page([{ articleBody: 'one' }, { articleBody: 'two' }]))).toEqual([]);
		expect(liveEntriesOf('<html><script type="application/ld+json">{"@type":"NewsArticle"}</script></html>')).toEqual([]);
		expect(liveEntriesOf('<html><script type="application/ld+json">{"liveBlogUpdate": [</script></html>')).toEqual([]);
	});
});

describe('entriesMovedOut', () => {
	const old = ['e5', 'e4', 'e3', 'e2', 'e1'].map(entry);

	it('names the oldest entries that left as new ones arrived', () => {
		expect(entriesMovedOut(old, ['e7', 'e6', 'e5', 'e4', 'e3'].map(entry)).map((e) => e.key)).toEqual(['e2', 'e1']);
	});

	it('names none when an entry was removed from the middle of the page', () => {
		expect(entriesMovedOut(old, ['e6', 'e5', 'e4', 'e2', 'e1'].map(entry))).toEqual([]);
		expect(entriesMovedOut(old, ['e6', 'e5', 'e3', 'e1'].map(entry))).toEqual([]);
	});

	it('names none when the page did not grow, when nothing stayed, or when a list is missing', () => {
		expect(entriesMovedOut(old, ['e5', 'e4', 'e3'].map(entry))).toEqual([]);
		expect(entriesMovedOut(old, ['e9', 'e8'].map(entry))).toEqual([]);
		expect(entriesMovedOut(old, ['e6', ...old.map((e) => e.key)].map(entry))).toEqual([]);
		expect(entriesMovedOut(null, old)).toEqual([]);
		expect(entriesMovedOut(old, [])).toEqual([]);
	});
});
