<script lang="ts">
	let { data, form } = $props();

	// The page is reloaded by each step, so the first value is the right one.
	const groups = form?.groups ?? [];
	let chosen = $state(groups.filter((group) => group.isInFeed).map((group) => group.shape));
	const chosenCount = $derived(groups.filter((group) => chosen.includes(group.shape)).reduce((sum, group) => sum + group.count, 0));
	const path = (url: string) => url.replace(/^https?:\/\/[^/]+/, '');
</script>

<svelte:head>
	<title>Import from Sitemap — NewsDiff</title>
</svelte:head>

<div class="import-page">
	<h1>Import from Sitemap</h1>
	<p class="subtitle">Seed version 1 for the articles a sitemap lists. No diffs or social posts are created — this establishes a baseline so future edits are detected.</p>
	<p class="subtitle">A sitemap lists every page of a site: archives, indexes and the front page as well as articles. Read it first, then choose which kinds of page are articles.</p>

	{#if form?.error}
		<p class="notice error">{form.error}</p>
	{/if}

	{#if form?.message}
		<p class="notice success">{form.message}</p>
	{/if}

	<form method="POST" action="?/preview">
		<div class="field">
			<label for="sitemapUrl">Sitemap URL</label>
			<input type="url" id="sitemapUrl" name="sitemapUrl" placeholder="https://example.com/sitemap.xml" value={form?.values?.sitemapUrl ?? ''} required />
		</div>

		<div class="field">
			<label for="feedId">Associate with feed</label>
			<select id="feedId" name="feedId" required>
				<option value="">Select a feed...</option>
				{#each data.feeds as feed}
					<option value={feed.id} selected={feed.id === form?.values?.feedId}>{feed.name}</option>
				{/each}
			</select>
		</div>

		<div class="field">
			<label for="since">Only pages dated on or after (optional)</label>
			<input type="date" id="since" name="since" value={form?.values?.since ?? ''} />
			<p class="hint">The date is the one in the address (/2026/08/15/), else the one the sitemap gives. With a date set, pages with no date are left out.</p>
		</div>

		<button type="submit" class="btn-import">Read sitemap</button>
	</form>

	{#if form?.groups}
		<section class="status">
			<h2>{form.total} pages in the sitemap</h2>
			{#if form.unreadSitemaps}
				<p class="notice error">{form.unreadSitemaps} of the sitemaps this index points to were not read (at most 50 are read at once, and a sitemap that fails is left out). Give one of them as the sitemap URL to import from it.</p>
			{/if}
			{#if groups.length === 0}
				<p class="hint">No page matches the date.</p>
			{:else}
				<p class="hint">Pages are grouped by the shape of their address (N is a number, * a name). Kinds the feed itself lists are ticked. Tick only articles: a page that changes whenever the site is rebuilt would be reported as edited.</p>
				<form method="POST" action="?/import">
					<input type="hidden" name="sitemapUrl" value={form.values.sitemapUrl} />
					<input type="hidden" name="feedId" value={form.values.feedId} />
					<input type="hidden" name="since" value={form.values.since} />
					<ul class="groups">
						{#each groups as group}
							<li>
								<label>
									<input type="checkbox" name="shape" value={group.shape} bind:group={chosen} />
									<code>{group.shape}</code>
									<span class="count">{group.count} {group.count === 1 ? 'page' : 'pages'}{group.dated < group.count ? `, ${group.count - group.dated} with no date` : ''}</span>
									{#if group.isInFeed}<span class="in-feed">in the feed</span>{/if}
								</label>
								<span class="examples">{group.examples.map(path).join('  ·  ')}</span>
							</li>
						{/each}
					</ul>
					<button type="submit" class="btn-import" disabled={data.status.running}>
						{data.status.running ? 'Import running...' : `Import ${chosenCount} pages`}
					</button>
				</form>
			{/if}
		</section>
	{/if}

	{#if data.status.total > 0}
		<section class="status">
			<h2>Import Status</h2>
			<div class="progress-bar">
				<div class="progress-fill" style="width: {data.status.total ? (data.status.processed / data.status.total * 100) : 0}%"></div>
			</div>
			<div class="stats">
				<span><strong>{data.status.processed}</strong> / {data.status.total} processed</span>
				<span class="stored">{data.status.stored} stored</span>
				<span class="skipped">{data.status.skipped} skipped</span>
				<span class="failed">{data.status.failed} failed</span>
				{#if data.status.running}
					<span class="running">Running...</span>
				{:else}
					<span class="done">Done</span>
				{/if}
			</div>

			{#if data.status.errors.length > 0}
				<details>
					<summary>{data.status.errors.length} errors</summary>
					<ul class="error-list">
						{#each data.status.errors as err}
							<li>{err}</li>
						{/each}
					</ul>
				</details>
			{/if}

			{#if data.status.running}
				<p class="hint">Refresh the page to see updated progress.</p>
			{/if}
		</section>
	{/if}
</div>

<style>
	.import-page { max-width: 640px; }
	.subtitle { color: var(--color-muted); margin-bottom: 1.5rem; font-size: 0.9rem; }

	.notice { padding: 0.75rem; border-radius: 0.25rem; margin-bottom: 1rem; font-size: 0.9rem; }
	.notice.error { background: var(--color-del-bg); color: var(--color-del-text); }
	.notice.success { background: var(--color-ins-bg); color: var(--color-ins-text); }

	.field { margin-bottom: 1rem; }
	.field label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.25rem; }
	.field input, .field select {
		width: 100%; padding: 0.5rem; border: 1px solid var(--color-border);
		border-radius: 0.25rem; font-family: inherit; font-size: 0.9rem;
	}

	.btn-import {
		padding: 0.5rem 1.5rem; background: var(--color-primary); color: white;
		border: none; border-radius: 0.25rem; cursor: pointer; font-size: 0.9rem;
	}
	.btn-import:hover { background: #1d4ed8; }
	.btn-import:disabled { opacity: 0.5; cursor: not-allowed; }

	.status { margin-top: 2rem; padding-top: 1.5rem; border-top: 1px solid var(--color-border); }
	.status h2 { font-size: 1rem; margin-bottom: 0.75rem; }

	.progress-bar { height: 8px; background: var(--color-border); border-radius: 4px; overflow: hidden; margin-bottom: 0.75rem; }
	.progress-fill { height: 100%; background: var(--color-primary); border-radius: 4px; transition: width 0.3s; }

	.stats { display: flex; gap: 1rem; flex-wrap: wrap; font-size: 0.85rem; color: var(--color-muted); }
	.stored { color: var(--color-ins-text); }
	.skipped { color: var(--color-muted); }
	.failed { color: var(--color-del-text); }
	.running { color: var(--color-primary); font-weight: 600; }
	.done { color: var(--color-ins-text); font-weight: 600; }

	.hint { font-size: 0.8rem; color: var(--color-muted); margin-top: 0.75rem; }

	.groups { list-style: none; padding: 0; margin: 1rem 0; }
	.groups li { padding: 0.5rem 0; border-bottom: 1px solid var(--color-border); }
	.groups label { display: flex; gap: 0.5rem; align-items: baseline; flex-wrap: wrap; font-size: 0.9rem; cursor: pointer; }
	.count { color: var(--color-muted); font-size: 0.85rem; }
	.in-feed { color: var(--color-ins-text); font-size: 0.8rem; font-weight: 600; }
	.examples { display: block; margin: 0.15rem 0 0 1.6rem; font-size: 0.8rem; color: var(--color-muted); word-break: break-all; }

	details { margin-top: 0.75rem; }
	summary { cursor: pointer; font-size: 0.85rem; color: var(--color-del-text); }
	.error-list { font-size: 0.8rem; color: var(--color-muted); margin-top: 0.5rem; padding-left: 1.5rem; }
	.error-list li { margin-bottom: 0.25rem; word-break: break-all; }
</style>
