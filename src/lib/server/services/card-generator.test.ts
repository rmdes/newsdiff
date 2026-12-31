import { describe, it, expect } from 'vitest';
import { cardSegments } from './card-generator';
import { generateDiffCard, generateAltText } from './card-generator';

describe('generateDiffCard', () => {
	it('returns a PNG buffer with diff content', async () => {
		const png = await generateDiffCard({
			feedName: 'NYT',
			articleTitle: 'Test Article',
			titleChanged: false,
			contentChanged: true,
			charsAdded: 42,
			charsRemoved: 10,
			diffHtml: '<div class="diff-content">The <del>quick</del><ins>slow</ins> brown fox jumps over the lazy dog.</div>'
		});
		expect(png).toBeInstanceOf(Buffer);
		expect(png[0]).toBe(0x89);
		expect(png[1]).toBe(0x50);
		expect(png[2]).toBe(0x4e);
		expect(png[3]).toBe(0x47);
	});
});

describe('generateAltText', () => {
	it('returns title change text when title changed', () => {
		const text = generateAltText({
			feedName: 'NYT', articleTitle: 'Test', titleChanged: true,
			contentChanged: false, charsAdded: 0, charsRemoved: 0,
			oldTitle: 'Old', newTitle: 'New'
		});
		expect(text).toContain('Before: Old');
		expect(text).toContain('After: New');
	});

	it('returns content change text when only content changed', () => {
		const text = generateAltText({
			feedName: 'NYT', articleTitle: 'Test', titleChanged: false,
			contentChanged: true, charsAdded: 50, charsRemoved: 20
		});
		expect(text).toContain('50 characters added');
		expect(text).toContain('20 characters removed');
	});
});

describe('cardSegments', () => {
	it('keeps room for the new paragraph when a long one was replaced', () => {
		const removed = Array.from({ length: 110 }, (_, i) => `old${i}`).join(' ');
		const added = Array.from({ length: 110 }, (_, i) => `new${i}`).join(' ');
		const segments = cardSegments(`Intro\n\n<del>${removed}</del>\n\n<ins>${added}</ins>\n\nEnd`);
		expect(segments.find((s) => s.type === 'del')?.value.startsWith('old0 old1')).toBe(true);
		expect(segments.find((s) => s.type === 'ins')?.value.startsWith('new0 new1')).toBe(true);
	});

	it('gives a lone long change the whole card', () => {
		expect(cardSegments(`<ins>${'n'.repeat(500)}</ins>`)[0].value).toBe('n'.repeat(500));
	});

	it('returns nothing when the diff has no marks', () => {
		expect(cardSegments('Just text')).toEqual([]);
	});
});

