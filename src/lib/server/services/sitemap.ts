/**
 * True for the address of one page of a paginated archive ("/notes/page/85/",
 * "?page=3"). A sitemap lists these beside the articles, and their text shifts
 * with every article published. Static site generators and WordPress all use
 * these forms.
 */
export function isPaginationUrl(url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (/\/page\/\d+\/?$/.test(parsed.pathname)) return true;
	return ['page', 'paged'].some((name) => /^\d+$/.test(parsed.searchParams.get(name) ?? '')) && parsed.pathname.endsWith('/');
}
