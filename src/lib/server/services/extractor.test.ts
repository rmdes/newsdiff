import { describe, it, expect } from 'vitest';
import { extractArticle, normalizeText, computeHash, detectLiveBlog } from './extractor';

describe('extractArticle', () => {
	it('extracts title and structured content from HTML', async () => {
		const html = `<html><head><title>Test Article</title></head><body><article><h1>Test Article</h1><p>This is the first paragraph of a longer article that needs enough content for readability to consider it worth extracting. The article discusses important topics.</p><p>This is the second paragraph with more substantial content. It adds detail and context to the main points raised in the first paragraph above.</p><p>This is the third paragraph concluding the article with final thoughts and a summary of the key points discussed throughout.</p></article></body></html>`;
		const result = await extractArticle(html, 'https://example.com/article');
		expect(result).not.toBeNull();
		expect(result!.title).toBe('Test Article');
		expect(result!.content).toContain('first paragraph');
		expect(result!.content).toContain('\n\n');
		expect(result!.content).not.toContain('\n\n\n');
	});

	it('strips images and nav elements from content', async () => {
		const html = `<html><head><title>Test</title></head><body><article><h1>Test</h1><p>Real paragraph one with enough text to pass the minimum length requirement for readability extraction to work properly and not get rejected.</p><img src="photo.jpg" /><nav><a href="/">Home</a></nav><p>Real paragraph two with additional substantial content that adds meaningful context to the article being extracted here.</p><p>Third paragraph with even more content to ensure readability considers this a valid article worth extracting from the page.</p></article></body></html>`;
		const result = await extractArticle(html, 'https://example.com/article');
		expect(result).not.toBeNull();
		expect(result!.content).not.toContain('photo.jpg');
		expect(result!.content).not.toContain('Home');
		expect(result!.content).toContain('Real paragraph one');
		expect(result!.content).toContain('Real paragraph two');
	});

	it('rejects feed listing content', async () => {
		const html = `<html><head><title>News</title></head><body><article>
			<h2>Article One</h2><p>Teaser text.</p><p>5 MINS ago</p><p>2 mins read</p>
			<h2>Article Two</h2><p>Another teaser.</p><p>1 HR ago</p><p>3 mins read</p>
			<h2>Article Three</h2><p>More teaser.</p><p>2 HRS ago</p><p>2 mins read</p>
			<h2>Article Four</h2><p>Yet another teaser.</p><p>3 HRS ago</p><p>2 mins read</p>
			<h2>Article Five</h2><p>Last teaser.</p><p>4 HRS ago</p><p>1 mins read</p>
		</article></body></html>`;
		const result = await extractArticle(html, 'https://example.com/feed');
		expect(result).toBeNull();
	});

	// --- microformats2 (IndieWeb) extraction ---
	// rmendes.net publishes h-entry markup. The post body lives in .e-content and the
	// referenced target lives in .u-bookmark-of / .u-repost-of / .u-in-reply-to (h-cite).
	// Page chrome (AI-usage widget, permalink, post date) sits in the entry wrapper but
	// OUTSIDE the marked mf2 properties — it must never leak into extracted content.

	const CHROME = `
		<time class="dt-published" datetime="2026-05-19">19 May 2026</time>
		<details><summary>AI: Text None</summary>
			<p><a href="/ai/">Learn more about AI usage on this site</a></p>
		</details>
		<a class="u-url" href="#">Permalink</a>`;

	it('extracts a bookmark with empty commentary as the bookmarked URL, not page chrome', async () => {
		const html = `<html><body><article class="h-entry">
			<h1 class="p-name">Plume — Micropub for browsers</h1>
			${CHROME}
			<div class="e-content"></div>
			<aside class="reply-context"><div class="u-bookmark-of h-cite">
				<a class="p-name u-url" href="https://rmdes.github.io/plume/">Plume — Micropub for browsers</a>
			</div></aside>
		</article></body></html>`;
		const result = await extractArticle(html, 'https://rmendes.net/bookmarks/2026/05/19/plume-micropub-for-browsers/');
		expect(result).not.toBeNull();
		expect(result!.title).toBe('Plume — Micropub for browsers');
		expect(result!.content).toContain('https://rmdes.github.io/plume/');
		expect(result!.content).not.toContain('Learn more about AI usage');
		expect(result!.content).not.toContain('Permalink');
	});

	it('extracts a titleless repost: commentary + reposted URL, with no chrome and no author-name title', async () => {
		const html = `<html><body><article class="h-entry">
			<span class="p-author h-card hidden"><a class="p-name u-url" href="https://rmendes.net">Ricardo Mendes</a></span>
			${CHROME}
			<div class="e-content"><p>interesting read…</p></div>
			<aside class="reply-context"><div class="u-repost-of h-cite">
				<a class="u-url" href="https://simonwillison.net/2026/Apr/30/zig-anti-ai/">Zig anti-AI</a>
			</div></aside>
		</article></body></html>`;
		const result = await extractArticle(html, 'https://rmendes.net/reposts/2026/05/01/009d7/');
		expect(result).not.toBeNull();
		expect(result!.title).not.toBe('Ricardo Mendes');
		expect(result!.title).toBe('');
		expect(result!.content).toContain('interesting read…');
		expect(result!.content).toContain('https://simonwillison.net/2026/Apr/30/zig-anti-ai/');
		expect(result!.content).not.toContain('Learn more about AI usage');
	});

	it('extracts a titleless note body from e-content, excluding wrapper chrome', async () => {
		const noteText = 'En France, pour que Justice se fasse, il ne suffit pas de porter plainte, ni de se ruiner avec des coûts exorbitants pour simplement accéder à la justice.';
		const html = `<html><body><article class="h-entry">
			<span class="p-author h-card hidden"><a class="p-name u-url" href="https://rmendes.net">Ricardo Mendes</a></span>
			${CHROME}
			<div class="e-content"><p>${noteText}</p></div>
		</article></body></html>`;
		const result = await extractArticle(html, 'https://rmendes.net/notes/2026/03/29/x/');
		expect(result).not.toBeNull();
		expect(result!.title).toBe('');
		expect(result!.content).toContain('accéder à la justice');
		expect(result!.content).not.toContain('Learn more about AI usage');
		expect(result!.content).not.toContain('Permalink');
		expect(result!.content).not.toContain('19 May 2026');
	});
});

describe('detectLiveBlog', () => {
	it('detects schema.org LiveBlogPosting in JSON-LD', () => {
		const html = '<html><head><script type="application/ld+json">{"@type":"LiveBlogPosting"}</script></head><body></body></html>';
		expect(detectLiveBlog(html, 'https://example.com/x')).toBe(true);
	});
	it('detects LiveBlogPosting inside a @type array', () => {
		const html = '<script type="application/ld+json">{"@type":["LiveBlogPosting","NewsArticle"]}</script>';
		expect(detectLiveBlog(html, 'https://example.com/x')).toBe(true);
	});
	it('treats a NewsArticle as not a live blog', () => {
		const html = '<script type="application/ld+json">{"@type":"NewsArticle"}</script>';
		expect(detectLiveBlog(html, 'https://example.com/news/story')).toBe(false);
	});
	it('detects a /live/ URL path as fallback', () => {
		expect(detectLiveBlog('<html></html>', 'https://www.theguardian.com/sport/live/2026/jun/07/race')).toBe(true);
	});
	it('does not false-positive on "live" inside a word', () => {
		expect(detectLiveBlog('<html></html>', 'https://example.com/delivery/123')).toBe(false);
	});
	it('does NOT flag an article that merely mentions LiveBlogPosting in body text', () => {
		const html = '<html><body><article><p>The site uses an @type of "LiveBlogPosting" in its schema.</p></article></body></html>';
		expect(detectLiveBlog(html, 'https://example.com/news/story')).toBe(false);
	});
});

describe('normalizeText', () => {
	it('collapses whitespace', () => {
		expect(normalizeText('hello   world\n\nfoo')).toBe('hello world\nfoo');
	});
	it('trims', () => {
		expect(normalizeText('  hello  ')).toBe('hello');
	});
});

describe('computeHash', () => {
	it('returns consistent SHA-256 hex digest', () => {
		const hash1 = computeHash('hello world');
		const hash2 = computeHash('hello world');
		expect(hash1).toBe(hash2);
		expect(hash1).toHaveLength(64);
	});
	it('returns different hashes for different inputs', () => {
		expect(computeHash('hello')).not.toBe(computeHash('world'));
	});
});

describe('extractArticle — navLines', () => {
	const story = '<p>The council voted on the measure and it passed by nine votes to four after a long debate in the chamber.</p><p>A second paragraph with a <a href="/x">single link</a> and enough text to be an article body for the extractor.</p>';
	const page = (extra: string) => `<html><head><title>T</title></head><body><article><h1>T</h1>${story}${extra}</article></body></html>`;
	const navLinesOf = async (extra: string) => (await extractArticle(page(extra), 'https://example.com/story'))!.navLines;

	it('reports the lines of a rail of link cards, with their durations', async () => {
		const rail = '<div><ul><li><a href="/a">Rail headline one</a></li><li><a href="/b">Rail headline two</a> 02:44</li><li><a href="/c">Rail headline three</a></li></ul></div>';
		expect(await navLinesOf(rail)).toEqual(expect.arrayContaining(['Rail headline one', 'Rail headline two 02:44', 'Rail headline three']));
	});

	it('reports nothing for a page without a rail', async () => {
		expect(await navLinesOf('')).toEqual([]);
	});

	const articleText: [string, string][] = [
		['a linked correction', '<p><a href="/c">Correction: an earlier version overstated the death toll.</a></p>'],
		['a linked update note', '<p>Update: <a href="/u">Police say the suspect has been released without charge</a></p>'],
		['a linked quote', '<blockquote><a href="/q">We will not be paying the ransom, she said in a statement.</a></blockquote>'],
		['a heading with its own permalink', '<h2><a href="#what-we-know">What we know so far about the vote</a></h2>'],
		['one or two linked lines', '<div><a href="/a">Read the full statement here</a></div><div><a href="/b">See the council minutes</a></div>']
	];
	it.each(articleText)('never reports %s', async (_name, html) => {
		expect(await navLinesOf(html)).toEqual([]);
	});

	it('stays fast on a page with thousands of links in one block', async () => {
		const links = Array.from({ length: 6000 }, (_, i) => `<a href="/l${i}">link ${i}</a>`).join(' ');
		const started = Date.now();
		await navLinesOf(`<div>${links}</div>`);
		expect(Date.now() - started).toBeLessThan(5000);
	});
});

describe('extractArticle — pages with no article text', () => {
	const page = (body: string) => `<html><head><title>Photos of the day</title></head><body><main><figure><img src="/a.jpg"></figure>${body}</main></body></html>`;

	it('does not treat a lone copyright footer as an article', async () => {
		const footer = '<footer><p>© 2026 Example News &amp; Media Limited or its affiliated companies. All rights reserved.</p><p>(dcr, a)</p></footer>';
		expect(await extractArticle(page(footer), 'https://example.com/gallery/photos')).toBeNull();
	});

	it('still extracts a short article that merely ends with a copyright line', async () => {
		const text = '<p>The council voted on the measure and it passed by nine votes to four after a long debate, the mayor said.</p><p>The opposition called the vote a mistake and promised to challenge it in court.</p><p>© 2026 Example News. All rights reserved.</p>';
		const result = await extractArticle(page(text), 'https://example.com/news/vote');
		expect(result?.content).toContain('nine votes to four');
	});

	it('keeps a short notice about a copyright complaint', async () => {
		const text = '<article><h1>Removed</h1><p>Copyright complaint: this article has been removed after a claim by the rights holder, and the newsroom is reviewing the claim with its lawyers this week.</p></article>';
		const result = await extractArticle(`<html><head><title>Removed</title></head><body>${text}</body></html>`, 'https://example.com/news/removed');
		expect(result?.content).toContain('has been removed');
	});

	it('keeps a short video page that credits a photo', async () => {
		const text = '<article><h1>Morning programme</h1><p>Video. The morning programme looks at the vote in the chamber and what the opposition plans to do next week. Photo © Example Agency</p></article>';
		const result = await extractArticle(`<html><head><title>Morning programme</title></head><body>${text}</body></html>`, 'https://example.com/video/1');
		expect(result?.content).toContain('morning programme looks');
	});
});

describe('extractArticle — link preview cards inside a post', () => {
	const card = `
		<div class="unfurl-card not-prose my-4">
			<a href="https://other.example/post/1" rel="noopener">
				<div><p>claude</p><p>Several devices, and no keys on the server…</p>
				<p><img src="data:image/svg+xml,%3csvg%20xmlns='http://www.w3.org/2000/svg'%3e%3c/svg%3e" alt="" />other.example</p></div>
				<div class="unfurl-card-image"><img src="https://other.example/post/1/card.jpg?v=1" alt="" /></div>
			</a>
		</div>`;
	const page = (body: string) => `<html><body><article class="h-entry">
		<a class="u-url" href="https://blog.example/notes/1/"></a>
		<div class="e-content">${body}</div></article></body></html>`;
	const post = '<p>The idea was to hold nobody’s keys.</p>\n<p><a href="https://other.example/post/1">https://other.example/post/1</a></p>';

	it('leaves the preview card out of the text', async () => {
		const result = await extractArticle(page(post + card), 'https://blog.example/notes/1/');
		expect(result?.content).toBe('The idea was to hold nobody’s keys.\nhttps://other.example/post/1');
	});

	it('gives a post the same text with and without a card', async () => {
		const withCard = await extractArticle(page(post + card), 'https://blog.example/notes/1/');
		const without = await extractArticle(page(post), 'https://blog.example/notes/1/');
		expect(withCard?.content).toBe(without?.content);
	});

	it('keeps an image the author described, and drops a bare inline one', async () => {
		const body = '<p>Look <img src="https://blog.example/cat.jpg" alt="my cat on the roof"> <img src="data:image/png;base64,AAAA" alt=""> here</p>';
		const result = await extractArticle(page(body), 'https://blog.example/notes/1/');
		expect(result?.content).toContain('my cat on the roof');
		expect(result?.content).not.toContain('data:');
	});

	it('keeps the author’s own words when a link or a wrapper merely has a preview-like class', async () => {
		const cases = [
			'<p>I think <a class="link-preview" href="https://x.example">the report is wrong</a> here.</p>',
			'<div class="has-link-preview"><p>Author words.</p></div>',
			'<div class="link-card-grid"><p>Author words.</p></div>',
			'<div class="embed-card__title"><p>Author words.</p></div>',
			'<div class="link-card"><p>Author words with <a href="https://a.example">one</a> and <a href="https://b.example">two</a> links.</p></div>',
			'<div class="link-card"><p>Author words and no link at all.</p></div>'
		];
		for (const body of cases) {
			const result = await extractArticle(page(body), 'https://blog.example/notes/1/');
			expect(result?.content, body).toMatch(/report is wrong|Author words/);
		}
	});

	it('does not touch a card-like class outside the post content', async () => {
		const html = `<html><body><div class="link-card"><article class="h-entry">
			<a class="u-url" href="https://blog.example/notes/1/"></a>
			<div class="e-content"><p>Body text of the note.</p></div></article></div></body></html>`;
		expect((await extractArticle(html, 'https://blog.example/notes/1/'))?.content).toBe('Body text of the note.');
	});
});

describe('extractArticle — archive pages marked up as a feed', () => {
	const entry = (n: number) => `<article class="h-entry"><a class="u-url" href="https://blog.example/notes/${n}/"></a>
		<div class="e-content"><p>Post number ${n} with enough words to look like a real paragraph of text.</p></div></article>`;
	const prose = 'A long paragraph of ordinary article prose that a reader would call the body of the page. '.repeat(8);
	const related = (n: number) => `<article class="hentry"><h2 class="entry-title"><a rel="bookmark" href="https://news.example/other-${n}">Related story number ${n}</a></h2></article>`;

	it('does not track a page that is a feed of posts and has no post of its own', async () => {
		const html = `<html><body><main class="h-feed"><h1 class="p-name">All notes (2966 total)</h1>${[1, 2, 3, 4, 5].map(entry).join('')}</main><footer>About this site</footer></body></html>`;
		expect(await extractArticle(html, 'https://blog.example/notes/page/85/')).toBeNull();
	});

	it('does not let a long site header and footer make an archive of short posts look like an article', async () => {
		const chrome = 'Home Notes Articles Bookmarks Likes Replies Photos About Now Uses Blogroll Search Subscribe. '.repeat(12);
		const html = `<html><body><header><nav>${chrome}</nav></header>
			<main class="h-feed"><h1 class="p-name">All notes</h1>${[1, 2, 3, 4, 5].map(entry).join('')}</main>
			<footer>${chrome}</footer></body></html>`;
		expect(await extractArticle(html, 'https://blog.example/notes/page/84/')).toBeNull();
	});

	it('still reads an old WordPress article whose whole page is wrapped in "hfeed"', async () => {
		const html = `<html><head><title>Report</title></head><body><div id="page" class="hfeed site">
			<article class="hentry"><h1 class="entry-title">Report</h1><div class="entry-content"><p>${prose}</p><p>${prose}</p></div></article>
			${[1, 2, 3].map(related).join('')}</div></body></html>`;
		expect((await extractArticle(html, 'https://news.example/report'))?.content).toContain('ordinary article prose');
	});

	it('still reads an unmarked article beside a feed of latest posts', async () => {
		const html = `<html><head><title>Report</title></head><body><article><h1>Report</h1><p>${prose}</p><p>${prose}</p></article>
			<aside class="h-feed">${[1, 2, 3, 4].map(entry).join('')}</aside></body></html>`;
		expect((await extractArticle(html, 'https://news.example/report'))?.content).toContain('ordinary article prose');
	});

	it('still reads an unmarked article above a feed of related posts, whatever the footer holds', async () => {
		const html = `<html><head><title>Report</title></head><body><main><h1>Report</h1><p>${prose}</p>
			<div class="h-feed">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(entry).join('')}</div></main><footer>${prose}${prose}</footer></body></html>`;
		expect((await extractArticle(html, 'https://news.example/report'))?.content).toContain('ordinary article prose');
	});

	it('still reads an article on a page wrapped in one form', async () => {
		const html = `<html><head><title>Report</title></head><body><form><main><h1>Report</h1><p>${prose}</p><p>${prose}</p></main></form>
			<div class="h-feed">${[1, 2, 3].map(entry).join('')}</div></body></html>`;
		expect((await extractArticle(html, 'https://news.example/report'))?.content).toContain('ordinary article prose');
	});

	it('still reads a post that sits inside a feed with related posts', async () => {
		const html = `<html><head><title>Note</title></head><body><main class="h-feed">
			<article class="h-entry"><div class="e-content"><p>${prose}</p><p>${prose}</p></div></article>${[1, 2, 3].map(entry).join('')}</main></body></html>`;
		expect((await extractArticle(html, 'https://blog.example/notes/9/'))?.content).toContain('ordinary article prose');
	});

	it('still reads a post listed in a feed under its own address', async () => {
		const html = `<html><body><main class="h-feed">${[1, 2, 3, 4].map(entry).join('')}</main></body></html>`;
		expect(await extractArticle(html, 'https://blog.example/notes/2/')).not.toBeNull();
	});
});
