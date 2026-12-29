import { describe, it, expect } from 'vitest';
import { collectTimeMarks, withMomentsForStamps } from './time-marks';
import { evaluateChange } from './differ';

const page = (body: string) => `<html><body><article>${body}</article></body></html>`;
const AT_10 = '2026-12-29T10:00:00.000Z';
const mark = (text: string, moment = AT_10) => `${moment}\t${text}`;

describe('collectTimeMarks — what the page marks as a time, with its moment', () => {
	it('collects <time datetime> text in any language, with one spelling per moment', () => {
		const marks = collectTimeMarks(
			page(`<time datetime="2026-12-29T10:00:00Z">Vor 7 Minuten</time>
				<time datetime="2026-12-29T11:00:00+01:00">idag 11:00</time>
				<time datetime="2026-12-29T19:00:00+09:00">12月29日 19:00</time>`)
		);
		expect(marks).toEqual([mark('Vor 7 Minuten'), mark('idag 11:00'), mark('12月29日 19:00')]);
	});

	it('also collects the parts of a stamp built from several elements', () => {
		const marks = collectTimeMarks(page('<time datetime="2026-12-29T10:00:00Z"><span>December 29, 2026</span><span>5:00 AM ET</span></time>'));
		expect(marks).toEqual(expect.arrayContaining([mark('December 29, 20265:00 AM ET'), mark('December 29, 2026'), mark('5:00 AM ET')]));
	});

	it('trusts only a datetime with a date and a clock time', () => {
		const html = page(`<time datetime="2026-03-24">24 March, 18:00</time><time datetime="2026">2026</time>
			<time datetime="PT3M31S">3:31</time><time datetime="1m">1 Min.</time><time datetime="Week 5">Week 5</time>
			<time datetime="۱۴۰۵/۰۱/۰۴">۴ فروردین</time><time datetime="1月12日">1月12日</time>`);
		expect(collectTimeMarks(html)).toEqual([]);
	});

	it('ignores a time element that wraps paragraphs, and digit-free parts', () => {
		const wrapped = page('<time datetime="2026-03-24T09:00:00Z"><p>Monday 24 March</p><p>Election postponed</p></time>');
		expect(collectTimeMarks(wrapped)).toEqual([]);
		const parts = collectTimeMarks(page('<time datetime="2026-12-29T10:00:00Z"><span>Monday</span> <span>10:00</span></time>'));
		expect(parts).toEqual([mark('Monday 10:00'), mark('10:00')]);
	});

	it('ignores <ins>/<del datetime>: their text is article content', () => {
		const html = page('<ins datetime="2026-12-29T10:00:00Z">Correction: 12 people died, not 48.</ins><del datetime="2026-12-29">The minister admitted it.</del>');
		expect(collectTimeMarks(html)).toEqual([]);
	});

	it('ignores time elements without a datetime, or wrapping long text', () => {
		expect(collectTimeMarks(page(`<time>02:24</time><time datetime="2026-12-29">${'x'.repeat(130)}</time>`))).toEqual([]);
	});

	it('returns nothing for a page without time markup', () => {
		expect(collectTimeMarks(page('<p>Plain text, 12:30.</p>'))).toEqual([]);
	});
});

describe('withMomentsForStamps', () => {
	it('gives the same moment the same token, however it is written', () => {
		const before = withMomentsForStamps('Intro.\n\nVor 7 Minuten\n\nBody.', [mark('Vor 7 Minuten')]);
		const after = withMomentsForStamps('Intro.\n\nvor  38 Minuten\n\nBody.', [mark('Vor 38 Minuten')]);
		expect(before).toBe(after);
		expect(before).not.toContain('Minuten');
	});

	it('gives different moments different tokens', () => {
		const before = withMomentsForStamps('Kickoff:\n18:00', [mark('18:00', '2026-12-29T18:00:00.000Z')]);
		const after = withMomentsForStamps('Kickoff:\n20:00', [mark('20:00', '2026-12-29T20:00:00.000Z')]);
		expect(before).not.toBe(after);
	});

	it('replaces a marked segment between separators and keeps the rest of the line', () => {
		const line = withMomentsForStamps('By Jane Doe | Vor 7 Minuten', [mark('Vor 7 Minuten')]);
		expect(line).toMatch(/^By Jane Doe \|⟦moment[a-zA-Z]+⟧$/);
	});

	it('never touches a marked string inside a sentence, nor a look-alike number', () => {
		const text = 'The hearing, set for December 29, 2026, was moved.\n331';
		expect(withMomentsForStamps(text, [mark('December 29, 2026'), mark('3:31')])).toBe(text);
	});

	it('leaves alone a text the page uses for two different moments', () => {
		const marks = [mark('18:00', '2026-12-29T18:00:00.000Z'), mark('18:00', '2026-12-28T18:00:00.000Z')];
		expect(withMomentsForStamps('18:00', marks)).toBe('18:00');
	});

	it('changes nothing without marks', () => {
		expect(withMomentsForStamps('Vor 7 Minuten', [])).toBe('Vor 7 Minuten');
		expect(withMomentsForStamps('Vor 7 Minuten', null)).toBe('Vor 7 Minuten');
	});
});

describe('evaluateChange with time marks', () => {
	const body = 'The council voted on the measure and it passed by nine votes to four after a long debate.';
	const ticked = { old: [mark('Vor 7 Minuten')], new: [mark('Vor 38 Minuten')] };
	const judge = (oldText: string, newText: string, timeMarks: { old: string[] | null; new: string[] | null }) =>
		evaluateChange('T', oldText, 'T', newText, { timeMarks }).isBoring;

	it('is boring when a stamp is rewritten for the same moment', () => {
		expect(judge(`Vor 7 Minuten\n\n${body}`, `Vor 38 Minuten\n\n${body}`, ticked)).toBe(true);
	});

	it('shows the same change when the page did not mark it, or only one version did', () => {
		expect(evaluateChange('T', `Vor 7 Minuten\n\n${body}`, 'T', `Vor 38 Minuten\n\n${body}`, {}).isBoring).toBe(false);
		expect(judge(`Vor 7 Minuten\n\n${body}`, `Vor 38 Minuten\n\n${body}`, { old: null, new: ticked.new })).toBe(false);
	});

	it('shows a real edit that comes with a ticking stamp', () => {
		expect(judge(`Vor 7 Minuten\n\n${body}`, `Vor 38 Minuten\n\n${body.replace('nine', 'ten')}`, ticked)).toBe(false);
	});

	it('shows a marked date whose moment changed (timeline corrected, kickoff moved)', () => {
		const moved = { old: [mark('Mars 24', '2026-03-24T00:00:00.000Z')], new: [mark('Mars 14', '2026-03-14T00:00:00.000Z')] };
		expect(judge(`${body}\n\nMars 24`, `${body}\n\nMars 14`, moved)).toBe(false);
	});

	it('shows a body value that merely looks like a time marked elsewhere on the page', () => {
		const rail = [mark('18:00', '2026-12-29T18:00:00.000Z'), mark('20:00', '2026-12-29T20:00:00.000Z'), mark('3:31'), mark('4:12', '2026-12-29T11:00:00.000Z')];
		expect(judge(`${body}\n\nKickoff:\n18:00`, `${body}\n\nKickoff:\n20:00`, { old: rail, new: rail })).toBe(false);
		expect(judge(`${body}\n\nDeath toll\n331`, `${body}\n\nDeath toll\n412`, { old: rail, new: rail })).toBe(false);
	});

	it('shows a marked line that was added or removed', () => {
		const hearing = [mark('12 Mars 2026', '2026-03-12T00:00:00.000Z')];
		expect(judge(`${body}\n\nNext hearing:\n12 Mars 2026`, `${body}\n\nNext hearing:`, { old: hearing, new: hearing })).toBe(false);
	});

	it('shows a date edited inside a sentence even if both dates are stamps elsewhere', () => {
		const both = [mark('March 24', '2026-03-24T00:00:00.000Z'), mark('April 2', '2026-04-02T00:00:00.000Z')];
		expect(judge(`${body} Election postponed to March 24.`, `${body} Election postponed to April 2.`, { old: both, new: both })).toBe(false);
	});

	it('never undoes what the text rules already hide', () => {
		const text = `Updated 7 minutes ago\n\n${body}`;
		expect(judge(text, text.replace('7', '38'), { old: null, new: [mark('Updated 38 minutes ago')] })).toBe(true);
		const moved = { old: [mark('Updated 3:10 PM', '2026-12-29T15:10:00.000Z')], new: [mark('Updated 4:10 PM', '2026-12-29T16:10:00.000Z')] };
		expect(judge(`Updated 3:10 PM\n\n${body}`, `Updated 4:10 PM\n\n${body}`, moved)).toBe(true);
	});

	it('never applies to the headline', () => {
		expect(evaluateChange('Vor 7 Minuten', body, 'Vor 38 Minuten', body, { timeMarks: ticked }).isBoring).toBe(false);
	});
});
