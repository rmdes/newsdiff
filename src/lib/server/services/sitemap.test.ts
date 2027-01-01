import { describe, it, expect } from 'vitest';
import { parseSitemap, pageDate, addressShape, groupPages, selectPages } from './sitemap';

const NOW = new Date('2026-12-31T12:00:00Z');

describe('parseSitemap', () => {
	it('reads pages with their dates', () => {
		const xml = `<urlset><url><loc> https://a.example/one?x=1&amp;y=2 </loc><lastmod>2026-12-01</lastmod></url>
			<url><loc>https://a.example/two</loc></url><url><loc>ftp://a.example/three</loc></url></urlset>`;
		expect(parseSitemap(xml)).toEqual({
			pages: [{ url: 'https://a.example/one?x=1&y=2', lastmod: '2026-12-01' }, { url: 'https://a.example/two' }],
			sitemaps: []
		});
	});

	it('reads an address wrapped in CDATA', () => {
		expect(parseSitemap('<urlset><url><loc><![CDATA[ https://a.example/x?a=1&b=2 ]]></loc></url></urlset>').pages).toEqual([{ url: 'https://a.example/x?a=1&b=2' }]);
	});

	it('reads a sitemap index as sitemaps, not as pages', () => {
		const xml = `<sitemapindex><sitemap><loc>https://a.example/s1.xml</loc><lastmod>2026-12-01</lastmod></sitemap></sitemapindex>`;
		expect(parseSitemap(xml)).toEqual({ pages: [], sitemaps: ['https://a.example/s1.xml'] });
	});
});

describe('pageDate', () => {
	it('reads the date the sitemap gives', () => {
		expect(pageDate({ url: 'https://a.example/story/x', lastmod: '2026-11-30T10:00:00+01:00' }, NOW)?.toISOString()).toBe('2026-11-30T09:00:00.000Z');
		expect(pageDate({ url: 'https://a.example/story/x', lastmod: '2026-12-31' }, new Date('2026-12-30T23:30:00Z'))?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
	});

	it('trusts a date in the address over the sitemap, which may give the time of the last build', () => {
		expect(pageDate({ url: 'https://a.example/2019/01/02/x', lastmod: '2026-12-31T10:00:00Z' }, NOW)?.toISOString()).toBe('2019-01-02T00:00:00.000Z');
	});

	it('reads a date in the address', () => {
		expect(pageDate({ url: 'https://a.example/notes/2026/08/15/abc/' }, NOW)?.toISOString()).toBe('2026-08-15T00:00:00.000Z');
		expect(pageDate({ url: 'https://a.example/2026/08/a-story.html' }, NOW)?.toISOString()).toBe('2026-08-01T00:00:00.000Z');
	});

	it('knows no date for an undated address, an impossible date or a date in the future', () => {
		for (const page of [{ url: 'https://a.example/about/' }, { url: 'https://a.example/stats/2016/' }, { url: 'https://a.example/item/2026/13/40/x' }, { url: 'https://a.example/1234/56/x' }, { url: 'https://a.example/x', lastmod: 'yesterday' }, { url: 'https://a.example/x', lastmod: '2027-06-01' }]) {
			expect(pageDate(page, NOW), page.url).toBeNull();
		}
	});
});

describe('addressShape', () => {
	it('gives pages of one kind the same shape', () => {
		expect(addressShape('https://a.example/notes/2026/12/31/d0966/')).toBe('/notes/N/N/N/*');
		expect(addressShape('https://a.example/notes/2019/01/02/some-long-slug/')).toBe('/notes/N/N/N/*');
		expect(addressShape('https://a.example/blog/page/143/')).toBe('/blog/page/*');
		expect(addressShape('https://a.example/notes/2026/12/31/20261231/')).toBe('/notes/N/N/N/*');
		expect(addressShape('https://a.example/about/')).toBe('/*');
		expect(addressShape('https://a.example/notes/')).toBe('/*');
		expect(addressShape('https://a.example/')).toBe('/');
		expect(addressShape('https://a.example/world/2026/a-long-story-slug.html')).toBe('/world/N/*');
		expect(addressShape('https://a.example/?p=123')).toBe('/?p');
		expect(addressShape('not a url')).toBe('?');
	});
});

describe('groupPages and selectPages', () => {
	const pages = [
		{ url: 'https://a.example/notes/2026/12/31/a/' },
		{ url: 'https://a.example/notes/2026/07/01/b/' },
		{ url: 'https://a.example/blog/page/2/' },
		{ url: 'https://a.example/blog/page/3/' },
		{ url: 'https://a.example/blog/page/4/' },
		{ url: 'https://a.example/about/' }
	];

	it('counts pages by shape, largest first, and ticks only the shapes the feed itself lists', () => {
		const groups = groupPages(pages, ['https://a.example/notes/2027/01/01/new/'], null, NOW);
		expect(groups.map((g) => [g.shape, g.count, g.dated, g.isInFeed])).toEqual([
			['/blog/page/*', 3, 0, false],
			['/notes/N/N/N/*', 2, 2, true],
			['/*', 1, 0, false]
		]);
		expect(groups[0].examples).toEqual(['https://a.example/blog/page/2/', 'https://a.example/blog/page/3/']);
	});

	it('with a date limit, keeps only pages known to be that recent', () => {
		const since = new Date('2026-08-01T00:00:00Z');
		expect(groupPages(pages, [], since, NOW).map((g) => [g.shape, g.count])).toEqual([['/notes/N/N/N/*', 1]]);
		expect(selectPages(pages, ['/notes/N/N/N/*', '/*'], since, NOW).map((p) => p.url)).toEqual(['https://a.example/notes/2026/12/31/a/']);
	});

	it('selects the pages of the chosen shapes only', () => {
		expect(selectPages(pages, ['/notes/N/N/N/*'], null, NOW)).toHaveLength(2);
		expect(selectPages(pages, [], null, NOW)).toEqual([]);
	});
});
