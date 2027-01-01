import { pgTable, serial, text, integer, boolean, timestamp, uniqueIndex, jsonb } from 'drizzle-orm/pg-core';
import type { LiveEntry } from '../services/live-entries';
import { relations } from 'drizzle-orm';

export const feeds = pgTable('feeds', {
	id: serial('id').primaryKey(),
	name: text('name').notNull(),
	url: text('url').notNull().unique(),
	siteName: text('site_name'),
	checkInterval: integer('check_interval').notNull().default(5),
	isActive: boolean('is_active').notNull().default(true),
	// Broadcast this feed's changes to Bluesky/fediverse. Off = track quietly.
	syndicate: boolean('syndicate').notNull().default(true),
	// Treat all title changes on this feed as noise (e.g. IndieWeb sites where the
	// title is identity, not a headline).
	ignoreTitleChanges: boolean('ignore_title_changes').notNull().default(false),
	lastError: text('last_error'),
	lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
	consecutiveErrors: integer('consecutive_errors').notNull().default(0),
	lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
	hubUrl: text('hub_url'),
	hubSecret: text('hub_secret'),
	hubLeaseExpiry: timestamp('hub_lease_expiry', { withTimezone: true }),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const articles = pgTable('articles', {
	id: serial('id').primaryKey(),
	feedId: integer('feed_id').notNull().references(() => feeds.id, { onDelete: 'cascade' }),
	url: text('url').notNull().unique(),
	firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
	lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
	// Last time the page was actually fetched and extracted (lastCheckedAt also counts failed attempts).
	lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
	lastChangedAt: timestamp('last_changed_at', { withTimezone: true }),
	checkCount: integer('check_count').notNull().default(0),
	isLiveBlog: boolean('is_live_blog').notNull().default(false)
});

export const versions = pgTable('versions', {
	id: serial('id').primaryKey(),
	articleId: integer('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
	title: text('title'),
	byline: text('byline'),
	contentText: text('content_text').notNull(),
	contentHash: text('content_hash').notNull(),
	/** "<moment>\t<text>" for each stamp the page marked as a time at this fetch. Null on older versions. */
	timeMarks: text('time_marks').array(),
	/** Lines that were link text on the page at this fetch. Null on older versions. */
	navLines: text('nav_lines').array(),
	/** The entries a live blog declared on its page, in page order (see services/live-entries). */
	liveEntries: jsonb('live_entries').$type<LiveEntry[]>(),
	versionNumber: integer('version_number').notNull(),
	archiveUrl: text('archive_url'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, (t) => ({
	// One version per (article, versionNumber). Closes the race where two
	// concurrent polls of the same URL both insert the "next" version.
	articleVersionUnq: uniqueIndex('versions_article_version_unq').on(t.articleId, t.versionNumber)
}));

export const diffs = pgTable('diffs', {
	id: serial('id').primaryKey(),
	articleId: integer('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
	oldVersionId: integer('old_version_id').notNull().references(() => versions.id, { onDelete: 'cascade' }),
	newVersionId: integer('new_version_id').notNull().references(() => versions.id, { onDelete: 'cascade' }),
	titleChanged: boolean('title_changed').notNull().default(false),
	contentChanged: boolean('content_changed').notNull().default(false),
	diffHtml: text('diff_html').notNull(),
	charsAdded: integer('chars_added').notNull().default(0),
	charsRemoved: integer('chars_removed').notNull().default(0),
	isBoring: boolean('is_boring').notNull().default(false),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const socialPosts = pgTable('social_posts', {
	id: serial('id').primaryKey(),
	diffId: integer('diff_id').notNull().references(() => diffs.id, { onDelete: 'cascade' }),
	platform: text('platform').notNull(),
	postUri: text('post_uri'),
	threadRootUri: text('thread_root_uri'),
	imagePath: text('image_path'),
	postedAt: timestamp('posted_at', { withTimezone: true }),
	error: text('error')
});

export const feedsRelations = relations(feeds, ({ many }) => ({
	articles: many(articles)
}));

export const articlesRelations = relations(articles, ({ one, many }) => ({
	feed: one(feeds, { fields: [articles.feedId], references: [feeds.id] }),
	versions: many(versions),
	diffs: many(diffs)
}));

export const versionsRelations = relations(versions, ({ one }) => ({
	article: one(articles, { fields: [versions.articleId], references: [articles.id] })
}));

export const diffsRelations = relations(diffs, ({ one, many }) => ({
	article: one(articles, { fields: [diffs.articleId], references: [articles.id] }),
	oldVersion: one(versions, { fields: [diffs.oldVersionId], references: [versions.id], relationName: 'oldVersion' }),
	newVersion: one(versions, { fields: [diffs.newVersionId], references: [versions.id], relationName: 'newVersion' }),
	socialPosts: many(socialPosts)
}));

export const socialPostsRelations = relations(socialPosts, ({ one }) => ({
	diff: one(diffs, { fields: [socialPosts.diffId], references: [diffs.id] })
}));
