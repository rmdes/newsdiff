import { describe, it, expect } from 'vitest';
import { isPaginationUrl } from './sitemap';

describe('isPaginationUrl', () => {
	it('recognises the pages of a paginated archive', () => {
		for (const url of ['https://blog.example/notes/page/85/', 'https://blog.example/blog/page/4', 'https://blog.example/featured/page/2/', 'https://blog.example/category/news/?paged=3', 'https://blog.example/?page=12']) {
			expect(isPaginationUrl(url), url).toBe(true);
		}
	});

	it('leaves articles alone, also when their address mentions a page', () => {
		for (const url of ['https://blog.example/notes/2026/12/31/d0966/', 'https://news.example/world/2026/front-page-review', 'https://news.example/page/about-us/', 'https://news.example/article.php?p=1234', 'https://blog.example/?p=123', 'https://news.example/story?id=7&page=2', 'not a url']) {
			expect(isPaginationUrl(url), url).toBe(false);
		}
	});
});
