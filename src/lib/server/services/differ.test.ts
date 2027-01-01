import { describe, it, expect } from 'vitest';
import { computeDiff, renderDiffView, isBoring, isBoringTitleChange, evaluateChange, isPureAddition } from './differ';

describe('evaluateChange', () => {
	it('reports a real headline + body edit as a non-boring change with both diff sections', () => {
		const r = evaluateChange(
			'Drones hit St Petersburg', 'Russia says 100 drones downed.',
			'Drones target St Petersburg', 'Russia says 140 drones were downed over Leningrad.',
			{ siteName: 'BBC News' }
		);
		expect(r.titleChanged).toBe(true);
		expect(r.contentChanged).toBe(true);
		expect(r.isBoring).toBe(false);
		expect(r.diffHtml).toContain('diff-title');
		expect(r.diffHtml).toContain('diff-content');
	});

	it('suppresses a site-identity title change but keeps the real content change', () => {
		const r = evaluateChange(
			'A Node on the Web', 'old body text here that is the note content',
			'', 'new body text here that is the note content rewritten',
			{ siteName: 'A Node on the Web' }
		);
		expect(r.titleChanged).toBe(false);              // identity noise, not a headline edit
		expect(r.contentChanged).toBe(true);
		expect(r.diffHtml).not.toContain('diff-title');  // no "A Node on the Web" title diff shown
		expect(r.diffHtml).toContain('diff-content');
		expect(r.isBoring).toBe(false);                  // content genuinely changed
	});

	it('honors a feed opting out of title tracking entirely', () => {
		const r = evaluateChange(
			'Real Headline One', 'body one',
			'Real Headline Two', 'body two changed',
			{ ignoreTitleChanges: true }
		);
		expect(r.titleChanged).toBe(false);
		expect(r.diffHtml).not.toContain('diff-title');
		expect(r.contentChanged).toBe(true);
	});

	it('marks a pure timestamp/whitespace change as boring', () => {
		const r = evaluateChange(
			'Headline', 'Posted 3:10 PM\n\nThe body is identical.',
			'Headline', 'Posted 4:20 PM\n\nThe  body is identical.',
			{}
		);
		expect(r.isBoring).toBe(true);
	});

	it('is boring when title noise rides along with boring content', () => {
		const r = evaluateChange(
			'A Node on the Web', 'Same content.',
			'', 'Same content.',
			{ siteName: 'A Node on the Web' }
		);
		expect(r.titleChanged).toBe(false);
		expect(r.isBoring).toBe(true);
	});

	it('marks a live-blog pure append as boring', () => {
		const r = evaluateChange(
			'', 'Entry one.\n\nEntry two.',
			'', 'Entry one.\n\nEntry two.\n\nEntry three.',
			{ isLiveBlog: true }
		);
		expect(r.isBoring).toBe(true);
	});

	it('marks a live-blog append-with-ticking-timers as boring', () => {
		const r = evaluateChange(
			'', '18m ago\n\nDRS enabled.\n\n1h ago\n\nLights out.',
			'', '2m ago\n\nCrash.\n\n27m ago\n\nDRS enabled.\n\n2h ago\n\nLights out.',
			{ isLiveBlog: true }
		);
		expect(r.isBoring).toBe(true);
	});

	it('keeps a live-blog edit of a past entry visible (not boring)', () => {
		const r = evaluateChange(
			'', 'DRS enabled 18m ago. Lights out 1h ago.',
			'', 'DRS disabled 27m ago. Lights out 2h ago.',
			{ isLiveBlog: true }
		);
		expect(r.isBoring).toBe(false);
	});

	it('does NOT treat a regular-article addition as boring', () => {
		const r = evaluateChange(
			'', 'Para one.',
			'', 'Para one. Para two added later.',
			{}
		);
		expect(r.isBoring).toBe(false);
	});
});

describe('isBoringTitleChange', () => {
	it('treats title removal (-> empty) as boring noise', () => {
		// Titleless posts (notes/reposts) correctly extract an empty title.
		expect(isBoringTitleChange('A Node on the Web', '')).toBe(true);
	});

	it('treats a change to/from the site identity as boring noise', () => {
		// Renaming the site/feed identity must not look like a real headline edit.
		expect(isBoringTitleChange('A Node on the Web', 'A New Identity', 'A Node on the Web')).toBe(true);
		expect(isBoringTitleChange('Old Site Name', 'New Site Name', 'New Site Name')).toBe(true);
	});

	it('treats identical titles as boring', () => {
		expect(isBoringTitleChange('Same Headline', 'Same Headline')).toBe(true);
	});

	it('treats a title that is nothing but a stamp as boring', () => {
		expect(isBoringTitleChange('Updated 3:10 PM', 'Updated 4:20 PM')).toBe(true);
	});

	it('does NOT hide a date or time changing inside a headline', () => {
		expect(isBoringTitleChange('Election postponed to March 24', 'Election postponed to April 2')).toBe(false);
		expect(isBoringTitleChange('Breaking news 3:10 PM', 'Breaking news 4:20 PM')).toBe(false);
	});

	it('does NOT suppress a real headline edit', () => {
		// The whole point of the app — genuine headline changes must still count.
		expect(isBoringTitleChange('Trump says X', 'Trump says Y', 'A Node on the Web')).toBe(false);
	});

	it('does NOT treat two distinct real headlines as boring', () => {
		// neither side is the site identity, both non-empty -> real change
		expect(isBoringTitleChange('Drones hit St Petersburg', 'Drones target St Petersburg')).toBe(false);
	});
});

describe('computeDiff', () => {
	it('detects word-level changes', () => {
		const result = computeDiff('The quick brown fox', 'The slow brown fox');
		expect(result.html).toContain('<del>');
		expect(result.html).toContain('<ins>');
		expect(result.charsAdded).toBeGreaterThan(0);
		expect(result.charsRemoved).toBeGreaterThan(0);
	});
	it('returns empty diff for identical text', () => {
		const result = computeDiff('same text', 'same text');
		expect(result.html).not.toContain('<ins>');
		expect(result.html).not.toContain('<del>');
		expect(result.charsAdded).toBe(0);
		expect(result.charsRemoved).toBe(0);
	});
	it('handles additions', () => {
		const result = computeDiff('hello', 'hello world');
		expect(result.html).toContain('<ins>');
		expect(result.charsAdded).toBeGreaterThan(0);
	});
	it('handles deletions', () => {
		const result = computeDiff('hello world', 'hello');
		expect(result.html).toContain('<del>');
		expect(result.charsRemoved).toBeGreaterThan(0);
	});
});

describe('isBoring', () => {
	it('returns true for whitespace-only changes', () => {
		expect(isBoring('hello  world', 'hello world')).toBe(true);
	});

	it('returns false for substantive changes', () => {
		expect(isBoring('The quick brown fox', 'The slow brown fox')).toBe(false);
	});

	it('returns true for identical content', () => {
		expect(isBoring('same', 'same')).toBe(true);
	});

	it('returns true for relative time changes ("8 HRS ago" -> "9 HRS ago")', () => {
		const old = 'Article title\n\nSome description.\n\n8 HRS ago\n\n2 mins read';
		const new_ = 'Article title\n\nSome description.\n\n9 HRS ago\n\n2 mins read';
		expect(isBoring(old, new_)).toBe(true);
	});

	it('returns true for "3 hours ago" -> "4 hours ago"', () => {
		const old = 'Great article content here.\n\nPublished 3 hours ago';
		const new_ = 'Great article content here.\n\nPublished 4 hours ago';
		expect(isBoring(old, new_)).toBe(true);
	});

	// Live blogs (e.g. Guardian) stamp every entry with abbreviated relative times
	// that tick on each poll. Only the "ago"/"old" form is stripped so real
	// measurements (a bare "16m") are never mistaken for a timestamp.
	it('returns true for abbreviated minutes "16m ago" -> "25m ago"', () => {
		// Neutral wording (no "posted"/"updated") so this exercises the abbreviation
		// stripping itself, not the boilerplate-keyword rule.
		const old = 'Key events\n\nThe standings shifted 16m ago in dramatic fashion.';
		const new_ = 'Key events\n\nThe standings shifted 25m ago in dramatic fashion.';
		expect(isBoring(old, new_)).toBe(true);
	});

	it('returns true for abbreviated hours "2h ago" -> "3h ago"', () => {
		expect(isBoring('Race report filed 2h ago.', 'Race report filed 3h ago.')).toBe(true);
	});

	it('treats abbreviated days "1d ago" -> "2d ago" inside a sentence as noise on a live blog only', () => {
		const old = 'The qualifying session ran 1d ago at Monaco.';
		const new_ = 'The qualifying session ran 2d ago at Monaco.';
		expect(isBoring(old, new_, { ticking: true })).toBe(true);
		expect(isBoring(old, new_)).toBe(false);
	});

	it('returns true when several live-blog timers tick but no entry is added', () => {
		const body = 'Antonelli leads the race.';
		const old = `${body}\n\n18m ago\n\nDRS enabled.\n\n1h ago\n\nLights out.`;
		const new_ = `${body}\n\n27m ago\n\nDRS enabled.\n\n2h ago\n\nLights out.`;
		expect(isBoring(old, new_)).toBe(true);
	});

	it('does NOT strip a bare abbreviated number without an "ago" suffix', () => {
		// "16m" here is a measurement/figure, not a timestamp — a real edit.
		expect(isBoring('A crowd of 16m gathered.', 'A crowd of 25m gathered.')).toBe(false);
	});

	it('returns false when a live-blog poll adds real new commentary', () => {
		const old = 'Key events\n\n18m ago\n\nLights out and away we go.';
		const new_ = 'Key events\n\n27m ago\n\nLights out and away we go.\n\n5m ago\n\nAntonelli takes the lead with a stunning overtake into the chicane.';
		expect(isBoring(old, new_)).toBe(false);
	});

	it('returns true for small numeric-only changes in large text', () => {
		const body = 'A'.repeat(500);
		expect(isBoring(`${body}\n\n123 views`, `${body}\n\n456 views`)).toBe(true);
	});

	it('returns false for real content changes even if small', () => {
		expect(isBoring('The president said hello', 'The president said goodbye')).toBe(false);
	});

	it('shows a change to a line that is only a date (it may be a heading or a schedule entry)', () => {
		const old = 'Article content.\n\nMar 24\n\n2 mins read';
		const new_ = 'Article content.\n\nMar 25\n\n2 mins read';
		expect(isBoring(old, new_)).toBe(false);
		expect(isBoring(old, 'Article content.\n\nMar 24\n\n3 mins read')).toBe(true);
	});

	it('shows an "Updated HH:MM" stamp glued to the article text; hides it on its own line', () => {
		const old = 'Published on 27/03/2026 - 12:39 GMT+1 Ukraine and Saudi Arabia agreed on defence cooperation.';
		const new_ = 'Published on 27/03/2026 - 12:39 GMT+1 • Updated 15:10 Ukraine and Saudi Arabia agreed on defence cooperation.';
		// A stamp glued to the article text cannot be told from a real line: shown.
		expect(isBoring(old, new_)).toBe(false);
		// On lines of their own the same stamps are noise.
		expect(isBoring('Published on 27/03/2026 - 12:39 GMT+1\n\nBody.', 'Published on 27/03/2026 - 12:39 GMT+1 • Updated 15:10\n\nBody.')).toBe(true);
	});

	it('returns true for "Updated March 27, 2026" appended', () => {
		const old = 'Some article content here.\n\nPublished March 27, 2026';
		const new_ = 'Some article content here.\n\nPublished March 27, 2026\n\nUpdated March 27, 2026 at 3:10 PM';
		expect(isBoring(old, new_)).toBe(true);
	});

	it('returns true for "Last modified: DATE" changes', () => {
		const old = 'Article text.\n\nLast modified: 2026-03-26';
		const new_ = 'Article text.\n\nLast modified: 2026-03-27';
		expect(isBoring(old, new_)).toBe(true);
	});

	it('returns true for "Updated TIME" replacing "Published TIME"', () => {
		const old = 'Content.\n\nPublished 12:39';
		const new_ = 'Content.\n\nUpdated 15:10';
		expect(isBoring(old, new_)).toBe(true);
	});
});

describe('isBoring — real edits that look like timestamps', () => {
	const pad = 'The court handed down its ruling on Tuesday after a lengthy trial. '.repeat(4);

	it('does NOT hide a changed duration ("30 months" -> "12 months")', () => {
		expect(isBoring(`${pad}He was sentenced to 30 months in prison.`, `${pad}He was sentenced to 12 months in prison.`)).toBe(false);
	});

	it('does NOT hide a changed duration in days', () => {
		expect(isBoring(`${pad}The ceasefire will last 3 days.`, `${pad}The ceasefire will last 10 days.`)).toBe(false);
	});

	it('does NOT hide a small changed figure in a long article', () => {
		expect(isBoring(`${pad}At least 12 people died.`, `${pad}At least 48 people died.`)).toBe(false);
	});

	it('does NOT swallow a sentence that merely starts with "Updated"', () => {
		expect(isBoring(
			`${pad}Updated guidance says masks are optional`,
			`${pad}Updated guidance says masks are mandatory`
		)).toBe(false);
	});

	it('does NOT swallow the rest of a line after an "Updated <time>" stamp', () => {
		expect(isBoring(
			'Updated 15:10 The minister said he was informed',
			'Updated 15:20 The minister said he was not informed'
		)).toBe(false);
	});

	it.each([
		['The victim was 12 years old.', 'The victim was 17 years old.'],
		['The baby was 3 days old.', 'The baby was 9 weeks old.'],
		['He sold 1,000 shares before the crash.', 'He sold 900,000 shares before the crash.'],
		['Police received 3 replies.', 'Police received 40 replies.'],
		['The minister posted 5 videos.', 'The minister published 5 videos.'],
		['The firm posted 5m in profit.', 'The firm posted 9m in profit.']
	])('does NOT hide the real edit %j -> %j', (oldText, newText) => {
		expect(isBoring(oldText, newText)).toBe(false);
		expect(isBoring(pad + oldText, pad + newText)).toBe(false);
	});

	it.each([
		['Updated 2 hours ago', 'Updated an hour ago'],
		['Updated 1 min ago', 'Updated just now'],
		['Updated 5 minutes ago', 'Updated moments ago'],
		['Updated 2 hours ago', 'Updated Friday at 3:10 PM'],
		['Published Monday 24 March', 'Published Tuesday 25 March'],
		['3 min. ago', '5 min. ago'],
		['2 hours and 5 mins ago', '3 hours and 9 mins ago'],
		['1 hr 5 mins ago', '2 hrs 9 mins ago'],
		['Updated 3h', 'Updated 4h'],
		['5-min read', '6-min read']
	])('still treats the stamp change %j -> %j as noise', (oldStamp, newStamp) => {
		expect(isBoring(`Body text.\n\n${oldStamp}`, `Body text.\n\n${newStamp}`)).toBe(true);
		expect(isBoring(`${pad}\n\n${oldStamp}`, `${pad}\n\n${newStamp}`)).toBe(true);
	});

	it('stays fast on pathological digit/whitespace runs', () => {
		const start = Date.now();
		isBoring('1.'.repeat(50000), '1.'.repeat(50000) + 'x');
		isBoring('updated' + ' '.repeat(50000), 'updated' + ' '.repeat(50000) + 'x');
		expect(Date.now() - start).toBeLessThan(2000);
	});

	it.each([
		['The summit will be held on March 24 in Paris.', 'The summit will be held on March 31 in Paris.'],
		['The vote is scheduled for 3:10 PM on Tuesday, officials said.', 'The vote is scheduled for 4:30 PM on Tuesday, officials said.'],
		['Applications must arrive by 2026-03-26 at the latest.', 'Applications must arrive by 2026-04-26 at the latest.'],
		['The deadline is March 24.', 'The deadline is March 31.'],
		['He was arrested on 12 June 2024 and charged a week later.', 'He was arrested on 19 June 2024 and charged a week later.'],
		['Mayor 5 districts backed the plan.', 'Mayor 7 districts backed the plan.']
	])('does NOT hide a date or time edited inside a sentence: %j -> %j', (oldText, newText) => {
		expect(isBoring(oldText, newText)).toBe(false);
		expect(isBoring(`${pad}\n\n${oldText}`, `${pad}\n\n${newText}`)).toBe(false);
	});

	it.each([
		['Published: 2026-03-26 09:00 UTC', 'Updated: 2026-03-27 11:30 UTC'],
		['By Jane Doe | Updated March 24, 2026 3:10 PM | 5 min read', 'By Jane Doe | Updated March 25, 2026 9:00 AM | 6 min read']
	])('still treats a stamp at the edge of a line as noise: %j -> %j', (oldLine, newLine) => {
		expect(isBoring(`Body text.\n\n${oldLine}`, `Body text.\n\n${newLine}`)).toBe(true);
		expect(isBoring(`${pad}\n\n${oldLine}\n\nMore body.`, `${pad}\n\n${newLine}\n\nMore body.`)).toBe(true);
	});

	it.each([
		['Updated today at 3:10 PM EDT', 'Updated today at 4:45 PM EDT'],
		['Updated yesterday at 3:10 PM ET', 'Updated today at 9:45 AM ET'],
		['Published Tue, Mar 24, 2026, 3:10 PM EDT', 'Published Tue, Mar 24, 2026, 4:10 PM EDT'],
		['Updated: 27.12.2026 14:05', 'Updated: 28.12.2026 09:35'],
		['Updated: 2026-12-28T14:05:33Z', 'Updated: 2026-12-28T14:35:02Z'],
		['a few minutes ago', '12 minutes ago'],
		['Updated less than a minute ago', 'Updated 1 minute ago'],
		['Jane Doe · 3 hours ago', 'Jane Doe · 4 hours ago']
	])('treats the stamp change %j -> %j as noise', (oldLine, newLine) => {
		expect(isBoring(`Body text.\n\n${oldLine}`, `Body text.\n\n${newLine}`)).toBe(true);
		expect(isBoring(`${pad}\n\n${oldLine}\n\nMore body.`, `${pad}\n\n${newLine}\n\nMore body.`)).toBe(true);
	});

	it.each([
		// a soft line-wrap inside a paragraph is not a line edge
		['The hearing has been moved to\nMarch 24 after a request.', 'The hearing has been moved to\nApril 2 after a request.'],
		['The court will sit on March 24\nand again a week later.', 'The court will sit on March 31\nand again a week later.'],
		// "may" the verb is not the month
		['At least 12 may have died, officials said.', 'At least 48 may have died, officials said.'],
		// a byline-looking sentence that opens with a date is still content
		['By March 24 the troops had left the town.', 'By March 31 the troops had left the town.'],
		['By Jane Doe on March 24, 2026 in Politics', 'By John Roe on March 24, 2026 in Politics']
	])('does NOT hide the real edit %j -> %j (position edge cases)', (oldText, newText) => {
		expect(isBoring(oldText, newText)).toBe(false);
		expect(isBoring(`${pad}\n\n${oldText}`, `${pad}\n\n${newText}`)).toBe(false);
	});

	// The rule: only a line that is wholly a stamp is noise.
	it.each([
		['Election postponed to March 24', 'Election postponed to April 2'],
		['Kickoff: 18:00', 'Kickoff: 20:45'],
		['March 24', 'April 2'],
		['24 March 2026', '25 March 2026'],
		['Friday 27 March 2026', 'Saturday 28 March 2026'],
		['March 24 marks one year since the invasion.', 'March 31 marks one year since the invasion.'],
		['15:10 Ukraine and Saudi Arabia agreed a deal.', '15:42 Ukraine and Saudi Arabia agreed a deal.'],
		['Ukraine and Saudi Arabia agreed a deal — 12:39 GMT+1', 'Ukraine and Saudi Arabia agreed a deal — 14:02 GMT+1'],
		['The report, published on March 24, blames the minister.', 'The report, published on March 31, blames the minister.'],
		['Doors open at 7:30 PM', 'Doors open at 8:00 PM'],
		['- Hearing: 12 May 2026', '- Hearing: 19 May 2026']
	])('a line with other words is content: %j -> %j is NOT boring', (oldLine, newLine) => {
		expect(isBoring(oldLine, newLine)).toBe(false);
		expect(isBoring(`${pad}\n\n${oldLine}\n\n${pad}`, `${pad}\n\n${newLine}\n\n${pad}`)).toBe(false);
		expect(isBoring(`${pad}\n\nUpdated 3:10 PM\n\n${oldLine}`, `${pad}\n\nUpdated 4:10 PM\n\n${newLine}`)).toBe(false);
	});

	it('does not hide the headline edit when evaluated as a title or as the body heading', () => {
		const body = (h: string) => `${h}\n\n${pad}`;
		const asTitle = evaluateChange('Election postponed to March 24', pad, 'Election postponed to April 2', pad, {});
		const asBody = evaluateChange('Election', body('Election postponed to March 24'), 'Election', body('Election postponed to April 2'), {});
		expect(asTitle.isBoring).toBe(false);
		expect(asBody.isBoring).toBe(false);
	});

	// Shapes taken from real stored diffs.
	it.each([
		['Updated 4m', 'Updated 1h'],
		['5h ago', '6h ago'],
		['First published on Thu 26 Mar 2026 09.00 CET', 'First published on Thu 26 Mar 2026 09.30 CET'],
		['Last modified on Fri 27 Mar 2026 14.02 GMT', 'Last modified on Sat 28 Mar 2026 08.15 GMT']
	])('a line that is wholly a stamp is noise: %j -> %j', (oldLine, newLine) => {
		expect(isBoring(`${pad}\n\n${oldLine}\n\n${pad}`, `${pad}\n\n${newLine}\n\n${pad}`)).toBe(true);
	});

	// Bare tickers are noise on live blogs only; on an article they may be content.
	it.each([
		['LIVE Updated 12m', 'LIVE Updated 18m'],
		['1m', '6m'],
		['18.45', '18.47'],
		['Sun 7 Jun 2026 18.45 CEST', 'Sun 7 Jun 2026 18.47 CEST'],
		['March 24, 2026 10:15 GMT+5:30', 'March 25, 2026 11:15 GMT+5:30'],
		['March 24, 2026 at 3:10 PM EST', 'March 25, 2026 at 9:00 AM EST'],
		['200 shares', '900 shares']
	])('bare ticker %j -> %j is noise on a live blog, content on an article', (oldLine, newLine) => {
		const o = `${pad}\n\n${oldLine}\n\n${pad}`;
		const n = `${pad}\n\n${newLine}\n\n${pad}`;
		expect(isBoring(o, n, { ticking: true })).toBe(true);
		expect(isBoring(o, n)).toBe(false);
	});

	// Found by review: each of these was hidden by an earlier, looser rule.
	it.each([
		['Kickoff: March 24, 18:00', 'Kickoff: April 2, 20:45'],
		['Polls Close March 24 at 18:00', 'Polls Close March 24 at 21:00'],
		['Trump Deadline: March 24, 20:00 EDT', 'Trump Deadline: April 7, 20:00 EDT'],
		['By March 24 All Schools Will Close', 'By April 2 All Schools Will Close'],
		['By 18:00 Friday, Hamas and Israel', 'By 12:00 Monday, Hamas and Israel'],
		['18:00', '21:00'],
		['10:00 – 12:00', '14:00 – 16:00'],
		['3.50', '4.75'],
		['3:16', '3:17'],
		['5m', '50m'],
		['30 days', '90 days'],
		['2 hours', '12 hours'],
		['Schedule\n10:00\nOpening remarks\n18:00\nVote', 'Schedule\n10:30\nOpening remarks\n20:00\nVote'],
		['Timeline\nMarch 24\n09:00\nTroops cross the border.', 'Timeline\nApril 2\n09:00\nTroops cross the border.'],
		['Live on Friday', 'Live on Saturday'],
		['Live at 18:00', 'Live at 21:00'],
		['Posted: Monday', 'Posted: Friday'],
		['Updated 10:00 - 16:00 are the new opening hours', 'Updated 12:00 - 14:00 are the new opening hours'],
		['Published Monday, the ban takes effect March 24', 'Published Friday, the ban takes effect March 24'],
		['Published March 24, the report says rates will rise', 'Published April 2, the report says rates will rise'],
		['He was sentenced to 6 months, read the ruling.', 'He was sentenced to 9 months, read the ruling.'],
		['The suspect, a 24 y old man, was held.', 'The suspect, a 42 y old man, was held.'],
		['The hostages were freed 3 days ago.', 'The hostages were freed 30 days ago.'],
		['By Jane Doe in Paris', 'By Jane Doe in Kyiv'],
		['By Jane Doe and John Roe | Updated 3:10 PM', 'By Jane Doe | Updated 3:10 PM'],
		['As of March 24', 'As of April 2'],
		// second review
		['Temperature hit -10 degrees.', 'Temperature hit 10 degrees.'],
		['The minister resigned.', 'The minister resigned?'],
		['The toll is 1,000 people.', 'The toll is 1.000 people.'],
		['The score was 6-1.', 'The score was 6/1.'],
		['Ratio of 2:1 in favour.', 'Ratio of 2-1 in favour.'],
		['Updated May 5 Guidance Requires Masks in Schools', 'Updated May 9 Guidance Requires Masks in Schools'],
		['Published March 24 The Smith report found fraud.', 'Published April 2 The Smith report found fraud.'],
		['Updated 14:00 Police confirm two dead.', 'Updated 16:00 Police confirm two dead.'],
		['Saturday 16 May 2026, 21:00', 'Saturday 23 May 2026, 21:00'],
		['Final | 16 May 2026 21:00 | Wembley', 'Final | 19 May 2026 20:00 | Wembley'],
		['Eurovision final | Saturday 16 May 2026 21:00', 'Eurovision final | Saturday 23 May 2026 21:00'],
		['He was last seen more than 2 hours ago.', 'He was last seen less than 2 hours ago.'],
		['It ended after 3 hours. Ago Perez won.', 'It ended after 9 hours. Ago Perez won.']
	])('never hides the real edit %j -> %j', (oldText, newText) => {
		expect(isBoring(oldText, newText)).toBe(false);
		expect(isBoring(`${pad}\n\n${oldText}\n\n${pad}`, `${pad}\n\n${newText}\n\n${pad}`)).toBe(false);
		expect(isBoringTitleChange(oldText.replace(/\n/g, ' '), newText.replace(/\n/g, ' '))).toBe(false);
	});

	it.each([
		['Views: 1204', 'Views: 1300'],
		['Comments (12)', 'Comments (14)'],
		['1,204 comments', '1,300 comments']
	])('treats the counter line %j -> %j as noise', (oldLine, newLine) => {
		expect(isBoring(`${pad}\n\n${oldLine}\n\n${pad}`, `${pad}\n\n${newLine}\n\n${pad}`)).toBe(true);
	});

	it('still treats engagement counters as noise', () => {
		expect(isBoring(`${pad}\n\n1,204 comments`, `${pad}\n\n1,310 comments`)).toBe(true);
	});

	it('still treats punctuation-only tweaks in long text as noise', () => {
		expect(isBoring(`${pad}He left - quickly.`, `${pad}He left — quickly.`)).toBe(true);
	});
});

describe('isPureAddition', () => {
	it('true for a pure append', () => {
		expect(isPureAddition('Entry one.\n\nEntry two.', 'Entry one.\n\nEntry two.\n\nEntry three.')).toBe(true);
	});
	it('true for a pure prepend (reverse-chron live blog)', () => {
		expect(isPureAddition('Entry one.\n\nEntry two.', 'Entry zero.\n\nEntry one.\n\nEntry two.')).toBe(true);
	});
	it('false when words are added to an entry already published', () => {
		const old = 'Snowden’s Saint Pierre beat the favourite.\n\nPreamble.';
		expect(isPureAddition(old, 'Snowden’s Saint Pierre beat the favourite in the Challow Hurdle.\n\nPreamble.')).toBe(false);
		expect(isPureAddition(old, 'Snowden’s Saint Pierre beat the favourite. He is unbeaten.\n\nPreamble.')).toBe(false);
		expect(evaluateChange('T', old, 'T', 'Snowden’s Saint Pierre beat the favourite in the Challow Hurdle.\n\nPreamble.', { isLiveBlog: true }).isBoring).toBe(false);
	});
	it('false when an existing entry is edited', () => {
		expect(isPureAddition('DRS enabled. Lights out.', 'DRS disabled. Lights out.')).toBe(false);
	});
	it('false when an existing entry is deleted', () => {
		expect(isPureAddition('Entry one. Entry two. Entry three.', 'Entry one. Entry three.')).toBe(false);
	});
	it('true for identical or empty-old', () => {
		expect(isPureAddition('same', 'same')).toBe(true);
		expect(isPureAddition('', 'brand new content')).toBe(true);
	});
	it('true for a prepend even when older entries’ timers ticked', () => {
		const old = '18m ago\n\nDRS enabled.\n\n1h ago\n\nLights out.';
		const new_ = '2m ago\n\nCrash at turn 1.\n\n27m ago\n\nDRS enabled.\n\n2h ago\n\nLights out.';
		expect(isPureAddition(old, new_)).toBe(true);
	});
	it('false for an edit even when timers also ticked', () => {
		const old = 'DRS enabled 18m ago. Lights out 1h ago.';
		const new_ = 'DRS disabled 27m ago. Lights out 2h ago.';
		expect(isPureAddition(old, new_)).toBe(false);
	});
});

describe('live blogs — Guardian-style stamps and entries added in two places', () => {
	const head = 'Darts last 16\n\nLIVE Updated 16m ago\n\nTue 29 Dec 2026 19.47 CET First published on Tue 29 Dec 2026 19.39 CET\n\nKey events\n\n';
	const body = '16m ago\n\nSet one\n\n40m ago\n\nPreamble\n\n16m ago\n\nSet one\n\nCross wins the first set with a 12-dart leg.\n\n40m ago\n\nPreamble\n\nGood evening and welcome.';
	const old = head + body;

	it('hides a tick from "now" to "1h ago"', () => {
		const a = 'Key events\n\nnow\n\nDay 16 round-up\n\nUpdated 45s ago';
		const b = 'Key events\n\n1h ago\n\nDay 16 round-up\n\nUpdated 1h ago';
		expect(isBoring(a, b, { ticking: true })).toBe(true);
		expect(isBoring(a, b)).toBe(false);
	});

	it('hides the header going from "LIVE Updated now" to "LIVE Updated 16m ago"', () => {
		expect(isBoring('Title\n\nLIVE Updated now\n\nText', 'Title\n\nLIVE Updated 16m ago\n\nText', { ticking: true })).toBe(true);
	});

	it.each([
		['Ban\n\nFrom 1 March 2027 10:00\n\nx', 'Ban\n\nFrom 1 April 2027 10:00\n\nx'],
		['Delay\n\nnow 45m\n\nx', 'Delay\n\nnow 90m\n\nx'],
		['Score\n\nFrom now on\n\nx', 'Score\n\nx'],
		['He wants it\n\nNow\n\nx', 'He wants it\n\nx']
	])('shows a change to text that merely contains "now" or "from": %j', (a, b) => {
		expect(evaluateChange('T', a, 'T', b, { isLiveBlog: true }).isBoring).toBe(false);
	});

	it('keeps "now" inside a sentence', () => {
		expect(isBoring('The talks are over now, he said', 'The talks are over, he said', { ticking: true })).toBe(false);
	});

	it('treats an entry added to the key-events list and to the body as a pure addition', () => {
		const next =
			'Darts last 16\n\nLIVE Updated now\n\nTue 29 Dec 2026 20.34 CET First published on Tue 29 Dec 2026 19.39 CET\n\nKey events\n\n' +
			'now\n\nSet two\n\n1h ago\n\nSet one\n\n1h ago\n\nPreamble\n\nnow\n\nSet two\n\nJoyce holds in 13 darts.\n\n1h ago\n\nSet one\n\nCross wins the first set with a 12-dart leg.\n\n1h ago\n\nPreamble\n\nGood evening and welcome.';
		expect(isPureAddition(old, next)).toBe(true);
		expect(evaluateChange('T', old, 'T', next, { isLiveBlog: true }).isBoring).toBe(true);
	});

	it('still shows an added entry when an earlier entry was reworded', () => {
		const next = (head + 'now\n\nSet two\n\n' + body).replace('a 12-dart leg', 'an 11-dart leg');
		expect(isPureAddition(old, next)).toBe(false);
		expect(evaluateChange('T', old, 'T', next, { isLiveBlog: true }).isBoring).toBe(false);
	});

	it('still shows an added entry when an earlier entry was removed', () => {
		const next = (head + 'now\n\nSet two\n\n' + body).replace('Good evening and welcome.', '');
		expect(isPureAddition(old, next)).toBe(false);
		expect(evaluateChange('T', old, 'T', next, { isLiveBlog: true }).isBoring).toBe(false);
	});

	it('still shows entries that were reordered', () => {
		const a = 'First entry text\n\nSecond entry text';
		expect(isPureAddition(a, 'New\n\nSecond entry text\n\nFirst entry text')).toBe(false);
	});
});

describe('isBoring — labelled date lines in other languages', () => {
	const body = 'Der Rat stimmte über die Maßnahme ab, sie wurde nach langer Debatte mit neun zu vier Stimmen angenommen.';
	const stamps: [string, string][] = [
		['Stand: 29.12.2026 • 12:46 Uhr', 'Stand: 29.12.2026 • 14:31 Uhr'],
		['Publié le 29/12/2026 à 06h45 , mis à jour le 29/12/2026 à 13h54', 'Publié le 29/12/2026 à 06h45 , mis à jour le 29/12/2026 à 14h36'],
		['Publicado a las: 08:01 EST 28/12/2026 y modificado a las 08:42', 'Publicado a las: 08:01 EST 28/12/2026 y modificado a las 09:15'],
		['Aktualisiert am 28.12.2026, 17.06 Uhr', 'Aktualisiert am 29.12.2026, 09.30 Uhr'],
		['Aggiornato il 28/12/2026 alle 17:06', 'Aggiornato il 29/12/2026 alle 08:12']
	];
	it.each(stamps)('hides a change to the stamp line %s', (before, after) => {
		expect(isBoring(`${before}\n\n${body}`, `${after}\n\n${body}`)).toBe(true);
	});

	const edits: [string, string][] = [
		['Stand: 25:24', 'Stand: 26:24'], // a score in a live ticker: no date, not a stamp
		['Stand: 29.12.2026 • 12 Tote', 'Stand: 29.12.2026 • 48 Tote'],
		['Die Wahl wurde auf den 24.03.2027 verschoben.', 'Die Wahl wurde auf den 02.04.2027 verschoben.'],
		['Stand der Verhandlungen: 29.12.2026 Einigung in Sicht', 'Stand der Verhandlungen: 30.12.2026 Einigung in Sicht'],
		['29.12.2026', '30.12.2026'], // a bare date line carries no label
		['Mis à jour : 3 morts', 'Mis à jour : 5 morts']
	];
	it.each(edits)('never hides %s -> %s', (before, after) => {
		expect(isBoring(`${before}\n\n${body}`, `${after}\n\n${body}`)).toBe(false);
	});
});

describe('computeDiff — stamps are not marked as changes', () => {
	it('leaves a line that only ticked unmarked, showing how it reads now', () => {
		const result = computeDiff('Title\n\nUpdated 3 hours ago\n\nThe vote passed.', 'Title\n\nUpdated 4 hours ago\n\nThe vote failed.');
		expect(result.html).toContain('Updated 4 hours ago');
		expect(result.html).not.toContain('<del>3</del>');
		expect(result.html).toContain('<del>passed</del><ins>failed</ins>');
		expect(result.charsAdded).toBe(6);
	});

	it('leaves bare live-blog timers unmarked only in live mode', () => {
		const a = 'Key events\n\n45s\n\nSet one';
		const b = 'Key events\n\n1h\n\nSet one';
		expect(computeDiff(a, b, { ticking: true }).html).not.toContain('<ins>');
		expect(computeDiff(a, b).html).toContain('<ins>1h</ins>');
	});

	it('still marks a changed date inside a sentence', () => {
		const result = computeDiff('Intro\n\nElection postponed to March 24, he said.', 'Intro\n\nElection postponed to April 2, he said.');
		expect(result.html).toContain('<del>March 24</del><ins>April 2</ins>');
	});

	it('keeps every line of the new text', () => {
		const next = 'A\n\nB changed\n\nC <b>\n\nD';
		const plain = computeDiff('A\n\nB\n\nC <b>\n\nD', next).html.replace(/<del>.*?<\/del>/gs, '').replace(/<\/?ins>/g, '');
		expect(plain).toBe('A\n\nB changed\n\nC &lt;b&gt;\n\nD');
	});
});

describe('computeDiff — what stays marked, and cost', () => {
	it('marks a relative time that changes inside a sentence', () => {
		expect(computeDiff('Intro\n\nThe blast was 2 hours ago.', 'Intro\n\nThe blast was 5 minutes ago.').html).toContain('<ins>');
	});

	it('leaves a stamp segment beside a byline unmarked', () => {
		expect(computeDiff('By Jane Doe | Updated 3:10 PM\n\nText', 'By Jane Doe | Updated 4:25 PM\n\nText').html).not.toContain('<ins>');
	});

	it('handles two unrelated 1,000-paragraph texts quickly', () => {
		const words = (seed: number) => Array.from({ length: 18 }, (_, i) => `w${(seed * 31 + i * 17) % 9973}`).join(' ');
		const a = Array.from({ length: 1000 }, (_, i) => words(i)).join('\n\n');
		const b = Array.from({ length: 1000 }, (_, i) => words(i + 5000)).join('\n\n');
		const started = Date.now();
		const result = computeDiff(a, b);
		expect(Date.now() - started).toBeLessThan(4000);
		expect(result.html.replace(/<del>[\s\S]*?<\/del>/g, '').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim()).toBe(b);
	});

	it('handles empty sides', () => {
		expect(computeDiff('', 'New text').html).toBe('<ins>New text</ins>');
		expect(computeDiff('Old text', '').html).toBe('<del>Old text</del>');
	});
});

describe('renderDiffView', () => {
	const paragraphs = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `Paragraph ${from + i}.`);
	const article = (middle: string) => [...paragraphs(10), middle, ...paragraphs(10, 11)].join('\n\n');

	it('folds long unchanged stretches and keeps a paragraph of context around the change', () => {
		const html = renderDiffView(article('The count was 12.'), article('The count was 48.'));
		expect(html).toContain('<del>12</del><ins>48</ins>');
		expect(html.match(/<details class="diff-fold">/g)).toHaveLength(2);
		expect(html).toContain('<summary>9 unchanged paragraphs</summary>');
		const visible = html.replace(/<details[\s\S]*?<\/details>/g, '');
		expect(visible).toContain('Paragraph 10.');
		expect(visible).toContain('Paragraph 11.');
		expect(visible).not.toContain('Paragraph 5.');
	});

	it('loses no text: unfolded, it reads as the new article', () => {
		const next = article('The count was 48.');
		const text = renderDiffView(article('The count was 12.'), next).replace(/<del>.*?<\/del>/gs, '').replace(/<summary>.*?<\/summary>/g, '').replace(/<\/?details[^>]*>/g, '\n').replace(/<[^>]+>/g, '');
		expect(text.replace(/\s+/g, ' ').trim()).toBe(next.replace(/\s+/g, ' '));
	});

	it('does not fold a short article', () => {
		expect(renderDiffView('One.\n\nTwo.\n\nThree.', 'One.\n\nTwo!\n\nThree.')).not.toContain('<details');
	});

	it('escapes article text inside folds', () => {
		const html = renderDiffView(['<script>x</script>', ...paragraphs(6), 'end'].join('\n\n'), ['<script>x</script>', ...paragraphs(6), 'END'].join('\n\n'));
		expect(html).not.toContain('<script>');
	});
});

describe('evaluateChange — pages that are only a copyright footer', () => {
	it('hides a change between two footer-only captures', () => {
		const footer = (v: string) => `©\n\n2026\n\nExample News & Media Limited or its affiliated companies. All rights reserved.\n\n(dcr, ${v})`;
		expect(evaluateChange('Cartoon', footer('a'), 'Cartoon', footer('b')).isBoring).toBe(true);
		expect(evaluateChange('Cartoon', footer('a'), 'Cartoon: new title', footer('b')).isBoring).toBe(false);
		expect(evaluateChange('T', footer('a'), 'T', 'A real article has replaced the footer here.').isBoring).toBe(false);
	});
});

describe('diff view — replaced, rewritten and stamp-only paragraphs', () => {
	it('shows unrelated paragraphs as removed and added whole, not woven together', () => {
		const html = computeDiff('Intro\n\nCuban drones leave experts skeptical over threat to US\n\nEnd', 'Intro\n\nCuban president vows never to surrender\n\nEnd').html;
		expect(html).toContain('<del>Cuban drones leave experts skeptical over threat to US</del>');
		expect(html).toContain('<ins>Cuban president vows never to surrender</ins>');
	});

	it('word-diffs a paragraph against its rewrite even when another paragraph was added before it', () => {
		const html = computeDiff('Intro\n\nThe council voted nine to four on Tuesday.\n\nEnd', 'Intro\n\nA new opening line here.\n\nThe council voted ten to three on Tuesday.\n\nEnd').html;
		expect(html).toContain('<ins>A new opening line here.</ins>');
		expect(html).toContain('The council voted <del>nine</del><ins>ten</ins> to <del>four</del><ins>three</ins> on Tuesday.');
	});

	it('does not mark stamp-only paragraphs that disappeared or appeared on a live blog', () => {
		const html = computeDiff('Key events\n\n42m ago\n\nGoal\n\n49m ago\n\nKick-off', 'Key events\n\nGoal\n\nKick-off\n\nUpdated 3m ago', { ticking: true });
		expect(html.html).not.toMatch(/<(ins|del)>/);
		expect(html.html).toContain('Updated 3m ago');
		expect(html.charsRemoved).toBe(0);
	});

	it('marks a removed or added paragraph that could be content, even on a live blog', () => {
		const gone = computeDiff('Final result\n\n9.58\n\nBolt wins', 'Final result\n\nBolt wins the race', { ticking: true });
		expect(gone.html).toContain('<del>9.58</del>');
		for (const line of ['100 m', '9.58', '24/03/2026 18:00', '12 comments', '10 years ago']) {
			expect(computeDiff('A\n\nZ', `A\n\n${line}\n\nZ`, { ticking: true }).html).toContain(`<ins>${line}</ins>`);
		}
	});

	it('shares one time budget across a whole diff', () => {
		const vocabulary = Array.from({ length: 300 }, (_, i) => `w${i}`);
		const shuffled = (seed: number) => Array.from({ length: 3000 }, (_, i) => vocabulary[(i * (seed * 2 + 7) + seed * 13) % 300]).join(' ');
		const a = Array.from({ length: 12 }, (_, i) => shuffled(i)).join('\n\n');
		const b = Array.from({ length: 12 }, (_, i) => shuffled(i + 40)).join('\n\n');
		const started = Date.now();
		const result = computeDiff(a, b);
		expect(Date.now() - started).toBeLessThan(4000);
		expect(result.html.replace(/<del>[\s\S]*?<\/del>/g, '').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim()).toBe(b);
	});

	it('leaves a ticking pinned-entry stamp unmarked on a live blog, but not a date', () => {
		expect(computeDiff('Summary\n\nFrom 25m ago\n\nText', 'Summary\n\nFrom 32m ago\n\nText', { ticking: true }).html).not.toContain('<ins>');
		expect(computeDiff('Ban\n\nFrom 1 March 2027 10:00\n\nx', 'Ban\n\nFrom 1 April 2027 10:00\n\nx', { ticking: true }).html).toContain('<ins>');
		expect(evaluateChange('T', 'Ban\n\nFrom 1 March 2027 10:00\n\nx', 'T', 'Ban\n\nFrom 1 April 2027 10:00\n\nx', { isLiveBlog: true }).isBoring).toBe(false);
	});

	it('puts no blank lines around a fold', () => {
		const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}.`);
		const html = renderDiffView([...paragraphs, 'Old end'].join('\n\n'), [...paragraphs, 'New end'].join('\n\n'));
		expect(html).toMatch(/^<details/);
		expect(html).toMatch(/<\/details>Paragraph 11\./);
	});

	it('still reads as the new text once marks are taken out', () => {
		const next = 'A\n\nCompletely different second paragraph\n\nC kept the same words here\n\nD';
		const html = computeDiff('A\n\nThe original second one\n\nC kept the same words there\n\nD', next).html;
		expect(html.replace(/<del>[\s\S]*?<\/del>/g, '').replace(/<\/?ins>/g, '').replace(/\n{3,}/g, '\n\n').trim()).toBe(next);
	});
});

describe('diff view — text without spaces between words', () => {
	it('marks the changed word of a Japanese sentence, not the whole sentence', () => {
		const html = computeDiff('前文\n\n首相は火曜日に辞任すると述べた。\n\n後文', '前文\n\n首相は水曜日に辞任すると述べた。\n\n後文').html;
		expect(html).toContain('首相は');
		expect(html).toMatch(/<del>火(曜日)?<\/del><ins>水(曜日)?<\/ins>/);
		expect(html).not.toContain('<del>首相');
	});

	it('marks the changed word of a Thai sentence', () => {
		const html = computeDiff('ก\n\nนายกรัฐมนตรีจะลาออกในวันอังคาร\n\nข', 'ก\n\nนายกรัฐมนตรีจะลาออกในวันพุธ\n\nข').html;
		expect(html).toMatch(/<del>[^<]{1,12}<\/del><ins>[^<]{1,12}<\/ins>/);
		expect(html).not.toContain('<del>นายก');
	});

	it('leaves spaced text to the ordinary word diff', () => {
		expect(computeDiff('The vote is on Tuesday.', 'The vote is on Wednesday.').html).toBe('The vote is on <del>Tuesday</del><ins>Wednesday</ins>.');
	});
});

describe('live blogs — entries that moved to an older page', () => {
	// As a page stores it: a key-events list, then the entries, newest first, with no mark between them.
	const keyEvents = 'Key events\n\n2h ago\n\nCeasefire talks resume in Geneva\n\n5h ago\n\nOpening summary\n\n';
	const third = 'Ceasefire talks resume in Geneva\n\nDelegations arrived at the Palais des Nations shortly after nine this morning.\n\nNo statement is expected before the afternoon session ends.';
	const second = 'The foreign minister declined to comment when asked about the timetable for a deal.';
	const first = 'Opening summary\n\nGood morning and welcome to our live coverage of the talks in Geneva today.\n\nHere is what we know so far about the positions of the two sides.';
	const fourth = 'A spokesperson says the afternoon session has been moved forward by an hour.';
	const old = `Talks live\n\n${keyEvents}${third}\n\n${second}\n\n${first}\n\nFrom 5h ago`;
	const entries = {
		e4: { key: 'e4', text: fourth },
		e3: { key: 'e3', text: third.replace('\n\n', '\n').replace(/\n\n/g, ' ') },
		e2: { key: 'e2', text: second },
		// The page cuts the body it declares: only the start of the entry is known.
		e1: { key: 'e1', text: 'Opening summary\nGood morning and welcome to our live coverage of the talks in Geneva today. Here is what we' }
	};
	const oldEntries = [entries.e3, entries.e2, entries.e1];
	const judge = (next: string, newEntries: { key: string; text: string }[] | null) =>
		evaluateChange('T', old, 'T', next, { isLiveBlog: true, liveEntries: { old: oldEntries, new: newEntries } }).isBoring;

	const slid = `Talks live\n\n${keyEvents}${fourth}\n\n${third}\n\n${second}\n\nFrom 5h ago`;

	it('hides a new entry arriving while the oldest entry leaves the page', () => {
		expect(judge(slid, [entries.e4, entries.e3, entries.e2])).toBe(true);
	});

	it('finds the start of the entry that left when the page puts a line of its own under the headline', () => {
		const stamped = (text: string) => text.replace('Opening summary\n\nGood morning', 'Opening summary\n\nPublished by the live desk\n\nGood morning');
		expect(evaluateChange('T', stamped(old), 'T', slid, { isLiveBlog: true, liveEntries: { old: oldEntries, new: [entries.e4, entries.e3, entries.e2] } }).isBoring).toBe(true);
	});

	it('shows the same text when the page does not say which entries it holds', () => {
		expect(judge(slid, null)).toBe(false);
		expect(evaluateChange('T', old, 'T', slid, { isLiveBlog: true }).isBoring).toBe(false);
	});

	it('shows it when the page says the oldest entry is still there: its text was deleted', () => {
		expect(judge(slid, [entries.e4, entries.e3, entries.e2, entries.e1])).toBe(false);
	});

	it('shows an entry still on the page that was reworded or cut while another left', () => {
		expect(judge(slid.replace('declined to comment', 'refused to comment'), [entries.e4, entries.e3, entries.e2])).toBe(false);
		expect(judge(slid.replace('\n\nNo statement is expected before the afternoon session ends.', ''), [entries.e4, entries.e3, entries.e2])).toBe(false);
	});

	it('shows an entry removed from the middle of the page', () => {
		const next = `Talks live\n\n${keyEvents}${fourth}\n\n${third}\n\n${first}\n\nFrom 5h ago`;
		expect(judge(next, [entries.e4, entries.e3, entries.e1])).toBe(false);
	});

	it('shows a key event dropped from the list at the top, even when its entry left the page', () => {
		expect(judge(slid.replace('5h ago\n\nOpening summary\n\n', ''), [entries.e4, entries.e3, entries.e2])).toBe(false);
	});

	describe('cases that must stay shown', () => {
		const long = (label: string) => `${label}: a sentence long enough to be found again on the page.`;
		const A = long('Entry A'), M = long('Entry M'), C = long('Entry C'), N = long('Entry N');
		const e = (key: string, text: string) => ({ key, text });
		const shown = (oldText: string, newText: string, oldList: { key: string; text: string }[], newList: { key: string; text: string }[]) =>
			evaluateChange('T', oldText, 'T', newText, { isLiveBlog: true, liveEntries: { old: oldList, new: newList } }).isBoring === false;

		it('a page kept oldest first, whose list is newest first: an edit below the entry that left', () => {
			const oldText = [C, A, 'Nobody was hurt, police said.'].join('\n\n');
			const newText = [A, 'Three people were hurt, police said.', N].join('\n\n');
			const m = e('m', 'Nobody was hurt, police said.');
			expect(shown(oldText, newText, [m, e('a', A), e('c', C)], [e('n', N), e('m2', 'x'), e('a', A)])).toBe(true);
			expect(shown(oldText, newText, [m, e('a', A), e('c', C)], [e('n', N), m, e('a', A)])).toBe(true);
		});

		it('a sentence two entries share, removed from the one that stayed', () => {
			const shared = 'The ministry declined to comment on the report.';
			const oldText = [A, shared, C, shared].join('\n\n');
			const newText = [N, A].join('\n\n');
			expect(shown(oldText, newText, [e('a', `${A} ${shared}`), e('c', `${C} ${shared}`)], [e('n', N), e('a', `${A} ${shared}`)])).toBe(true);
		});

		it('a line removed between a heading and the entry that left, when that entry’s text opens with the heading', () => {
			const oldText = ['What we know', 'Forty people were arrested overnight in the capital.', 'Timeline', C].join('\n\n');
			const newText = [N, 'What we know'].join('\n\n');
			const a = e('a', 'Forty people were arrested overnight in the capital.');
			expect(shown(oldText, newText, [a, e('c', `What we know ${C}`)], [e('n', N), a])).toBe(true);
		});

		it('an entry removed from the page while a listed entry that was never on the page leaves the list', () => {
			const headline = 'Ceasefire announced after a night of talks in Geneva';
			const oldText = [headline, A, M].join('\n\n');
			const newText = [N, headline, A].join('\n\n');
			expect(shown(oldText, newText, [e('a', A), e('m', M), e('h', `${headline} and more`)], [e('n', N), e('a', A), e('m', M)])).toBe(true);
		});

		it('a list that names the latest entries only: an older entry reworded, or cut, while still on the page', () => {
			const B = 'Entry B: the bridge will remain closed until further notice.';
			const lists = [[e('a', A), e('b', B)], [e('n', N), e('a', A)]] as const;
			expect(shown([A, B, C].join('\n\n'), [N, A, 'Entry B: the bridge will reopen on Wednesday morning.', C].join('\n\n'), [...lists[0]], [...lists[1]])).toBe(true);
			expect(shown([A, B, C].join('\n\n'), [N, A, B].join('\n\n'), [...lists[0]], [...lists[1]])).toBe(true);
		});

		it('a sign-off two entries end with, cut from the one that stayed', () => {
			const signOff = 'We will bring you more on this story as soon as we have it.';
			expect(shown([A, signOff, C, signOff].join('\n\n'), [N, A].join('\n\n'), [e('a', A), e('c', `${C} ${signOff}`)], [e('n', N), e('a', A)])).toBe(true);
		});

		it('the oldest entry given a new date and reworded in place', () => {
			const B = 'Entry B: the bridge will remain closed until further notice.';
			const B2 = 'Entry B: the bridge will reopen on Wednesday morning.';
			expect(shown([A, B].join('\n\n'), [N, A, B2].join('\n\n'), [e('a', A), e('b', B)], [e('n', N), e('a', A), e('b2', B2)])).toBe(true);
		});

		it('a line of a long entry that stayed, cut just above the entry that left, under a word that entry opens with', () => {
			const departed = 'President Macron spoke to reporters outside the Elysee palace this evening.';
			const cut = 'Police later said that two of the people detained had been released without charge.';
			expect(shown([A, M, 'President', cut, departed].join('\n\n'), [N, A, M].join('\n\n'), [e('a', A), e('m', M), e('d', departed)], [e('n', N), e('a', A), e('m', M)])).toBe(true);
		});

		it('short lines of an entry that stayed, cut just above the entry that left, which names them', () => {
			const departed = e('d', 'Overnight summary\nAir raid alerts sounded in Kharkiv and Odesa through the night.');
			const oldText = [A, M, 'Kharkiv', 'Odesa', 'Overnight summary', 'Air raid alerts sounded in Kharkiv and Odesa through the night.'].join('\n\n');
			expect(shown(oldText, [N, A, M, 'Kharkiv'].join('\n\n'), [e('a', A), e('m', M), departed], [e('n', N), e('a', A), e('m', M)])).toBe(true);
			expect(shown(oldText, [N, A, M].join('\n\n'), [e('a', A), e('m', M), departed], [e('n', N), e('a', A), e('m', M)])).toBe(true);
			// With those lines kept, the same change is the window sliding.
			expect(shown(oldText, [N, A, M, 'Kharkiv', 'Odesa'].join('\n\n'), [e('a', A), e('m', M), departed], [e('n', N), e('a', A), e('m', M)])).toBe(false);
		});

		it('a headline alone is not taken for the entry: its body must follow', () => {
			const departed = e('d', 'Summary\nHere is where things stand at the end of the second day of talks.');
			const oldText = [A, M, 'Summary', 'A line of the long entry above that the list does not hold.'].join('\n\n');
			expect(shown(oldText, [N, A, M].join('\n\n'), [e('a', A), e('m', M), departed], [e('n', N), e('a', A), e('m', M)])).toBe(true);
		});

		it('entries still listed that mostly cannot be found on the page', () => {
			const oldText = [A, M, C].join('\n\n');
			const newText = [N, A, M].join('\n\n');
			const unseen = (key: string) => e(key, `Text the page never shows anywhere at all, not once (${key}).`);
			expect(shown(oldText, newText, [e('a', A), unseen('m'), unseen('p'), e('c', C)], [e('n', N), e('a', A), unseen('m'), unseen('p')])).toBe(true);
			// The same change is growth once the entries still listed are found above the one that left.
			expect(shown(oldText, newText, [e('a', A), e('m', M), e('c', C)], [e('n', N), e('a', A), e('m', M)])).toBe(false);
			// One entry with nothing to find (a picture) among several does not prevent it.
			expect(shown(oldText, newText, [e('a', A), e('m', M), unseen('p'), e('c', C)], [e('n', N), e('a', A), e('m', M), unseen('p')])).toBe(false);
		});
	});
});

