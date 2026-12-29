import { describe, it, expect } from 'vitest';
import { sharedLines } from './furniture';
import { evaluateChange } from './differ';

const body = 'The council voted on the measure and it passed by nine votes to four after a long debate.';
const article = (extra: string[]) => [body, ...extra].join('\n\n');

const feedOf = (count: number, carrying: number, line: string) =>
	Array.from({ length: count }, (_, i) => [i < carrying ? `${line}\n\nStory ${i}.` : `Story ${i}.`]);

describe('sharedLines — page furniture is what most of a feed\'s other articles also carry', () => {
	it('returns a line carried by at least half of the other articles', () => {
		expect(sharedLines(feedOf(20, 10, 'Latest news')).has('Latest news')).toBe(true);
		expect(sharedLines(feedOf(20, 19, 'Latest news')).has('Latest news')).toBe(true);
		expect(sharedLines(feedOf(4, 3, 'Latest news')).has('Latest news')).toBe(true);
	});

	it('does not treat text shared by a few related stories as furniture', () => {
		expect(sharedLines(feedOf(20, 5, 'At least 12 people were killed.')).has('At least 12 people were killed.')).toBe(false);
		expect(sharedLines(feedOf(20, 9, 'Correction: an earlier version misnamed the minister.')).size).toBe(0);
		expect(sharedLines(feedOf(4, 2, 'Reused background paragraph.')).size).toBe(0);
	});

	it('never finds furniture with fewer than three other articles', () => {
		expect(sharedLines(feedOf(2, 2, 'Banner')).size).toBe(0);
		expect(sharedLines([]).size).toBe(0);
	});

	it('counts an article once, whichever of its versions carries the line', () => {
		const others = [['Banner A\n\nx', 'Banner B\n\nx'], ['Banner B\n\ny', 'Banner B\n\ny'], ['Banner B\n\nz'], ['w']];
		const furniture = sharedLines(others);
		expect(furniture.has('Banner B')).toBe(true);
		expect(furniture.has('Banner A')).toBe(false);
	});

	it('ignores whitespace differences', () => {
		expect(sharedLines([['Latest  news \n\na'], [' Latest news\n\nb'], ['Latest news\n\nc']]).has('Latest news')).toBe(true);
	});
});

describe('sharedLines — a rail on only some pages needs a second witness', () => {
	const rail = 'Eye Opener: Lawmakers question Cuba strikes';

	it('accepts a line two other articles carry when it is link text on this page', () => {
		expect(sharedLines(feedOf(14, 2, rail), [rail]).has(rail)).toBe(true);
		expect(sharedLines(feedOf(2, 2, rail), [` ${rail} `]).has(rail)).toBe(true);
	});

	it('does not accept it from one other article, or when it is not link text', () => {
		expect(sharedLines(feedOf(14, 1, rail), [rail]).size).toBe(0);
		expect(sharedLines(feedOf(14, 4, rail)).size).toBe(0);
	});

	it('keeps a paragraph shared by related stories as content', () => {
		const shared = 'At least 12 people were killed.';
		expect(sharedLines(feedOf(14, 5, shared), [rail]).has(shared)).toBe(false);
	});

	it('keeps a link list of its own as content: nobody else carries it', () => {
		expect(sharedLines(feedOf(14, 0, rail), ['My bookmark of the day']).size).toBe(0);
	});
});

describe('evaluateChange with furniture', () => {
	const furniture = new Set(['Live: Trump says Cuba a ‘direct threat’ to US', 'Live: Trump says strikes were carried out', 'Alerte info', '01:00']);

	it('is boring when only furniture lines changed', () => {
		const r = evaluateChange('T', article(['Live: Trump says strikes were carried out']), 'T', article(['Live: Trump says Cuba a ‘direct threat’ to US']), { furniture });
		expect(r.isBoring).toBe(true);
		expect(r.contentChanged).toBe(true);
	});

	it('is boring when furniture is added or removed', () => {
		expect(evaluateChange('T', article([]), 'T', article(['Alerte info', '01:00']), { furniture }).isBoring).toBe(true);
		expect(evaluateChange('T', article(['Alerte info']), 'T', article([]), { furniture }).isBoring).toBe(true);
	});

	it('still shows a real edit that comes with a furniture change', () => {
		const r = evaluateChange('T', article(['Live: Trump says strikes were carried out']), 'T', article(['Live: Trump says Cuba a ‘direct threat’ to US']).replace('nine votes', 'ten votes'), { furniture });
		expect(r.isBoring).toBe(false);
	});

	it('still shows a title change', () => {
		const r = evaluateChange('Old headline', article(['Alerte info']), 'New headline', article([]), { furniture });
		expect(r.isBoring).toBe(false);
	});

	it('shows an edit to a paragraph that a few related stories share', () => {
		const shared = sharedLines([...feedOf(20, 5, 'At least 12 people were killed.'), ...feedOf(20, 5, 'At least 48 people were killed.')].slice(0, 20));
		const r = evaluateChange('T', article(['At least 12 people were killed.']), 'T', article(['At least 48 people were killed.']), { furniture: shared });
		expect(r.isBoring).toBe(false);
	});

	it('shows a live-blog edit to a line other articles carry (not a pure addition)', () => {
		const known = new Set(['At least 12 people were killed.']);
		const r = evaluateChange('', article(['At least 12 people were killed.']), '', article(['At least 48 people were killed.']), { furniture: known, isLiveBlog: true });
		expect(r.isBoring).toBe(false);
	});

	it('changes nothing when no furniture is known', () => {
		const r = evaluateChange('T', article(['Live: Trump says strikes were carried out']), 'T', article(['Live: Trump says Cuba a ‘direct threat’ to US']), {});
		expect(r.isBoring).toBe(false);
	});
});
