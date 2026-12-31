import { createBot, text, link, Image, type Session, type Text } from "@fedify/botkit";
import { RedisMessageQueue } from "@fedify/redis";
import { ExpiringKeyCacheStore } from "./key-cache-store";
import Redis from "ioredis";
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Lazy-initialized bot instance (avoid connecting to Redis at import time)
let _bot: ReturnType<typeof createBot<void>> | undefined;
let _botFetch: ((request: Request) => Promise<Response>) | undefined;

function getRedis(): Redis {
	return new Redis({
		host: process.env.REDIS_HOST || 'localhost',
		port: Number(process.env.REDIS_PORT) || 6379,
		password: process.env.REDIS_PASSWORD || undefined
	});
}

interface BotProfileField {
	name: string;
	value: string;
}

interface BotProfile {
	username: string;
	displayName: string;
	summary: string;
	avatarUrl: string;
	headerUrl: string;
	fields: BotProfileField[];
}

function profilePath(): string {
	return join(process.env.BOT_CONFIG_DIR || '/app/data/config', 'bot-profile.json');
}

// The bot HTTP server and the web app are separate processes (separate
// containers in the Docker stack) that share only the config directory, so the
// profile file's mtime is how the server learns the profile was edited.
let _profileMtime = 0;

function profileMtime(): number {
	try {
		return statSync(profilePath()).mtimeMs;
	} catch {
		return 0; // no profile saved yet — defaults apply
	}
}

function loadProfileSync(): BotProfile {
	const defaults: BotProfile = {
		username: process.env.BOT_USERNAME || 'bot',
		displayName: process.env.BOT_NAME || 'NewsDiff Bot',
		summary: 'I track changes in news articles and post the diffs. Follow me to see when headlines and content get edited after publication.',
		avatarUrl: '',
		headerUrl: '',
		fields: []
	};

	try {
		const data = readFileSync(profilePath(), 'utf-8');
		return { ...defaults, ...JSON.parse(data) };
	} catch {
		return defaults;
	}
}

function getBot() {
	const mtime = profileMtime();
	if (_bot && mtime === _profileMtime) return _bot;
	// ponytail: a profile edit builds a fresh bot and leaves the old one's Redis
	// connections open. Fine for rare admin edits; close them if that changes.
	_profileMtime = mtime;

	const profile = loadProfileSync();
	const origin = process.env.BOT_ORIGIN || process.env.ORIGIN || "https://localhost";

	// Build properties from profile fields
	const properties: Record<string, Text<'block' | 'inline', void>> = {};
	for (const field of profile.fields) {
		if (!field.name || !field.value) continue;
		// If the value looks like a URL, use link(); otherwise use text``
		try {
			new URL(field.value);
			properties[field.name] = link(field.value);
		} catch {
			properties[field.name] = text`${field.value}`;
		}
	}

	// Add default Website field if not in profile fields
	if (!properties['Website'] && origin) {
		properties['Website'] = link(origin);
	}

	_bot = createBot<void>({
		username: profile.username,
		name: profile.displayName,
		summary: text`${profile.summary}`,
		icon: profile.avatarUrl ? new URL(profile.avatarUrl) : undefined,
		image: profile.headerUrl ? new URL(profile.headerUrl) : undefined,
		properties,
		software: {
			name: "newsdiff",
			version: "0.1.0",
			homepage: new URL(origin),
		},
		pages: {
			color: "blue",
		},
		kv: new ExpiringKeyCacheStore(getRedis()),
		queue: new RedisMessageQueue(() => getRedis()),
		behindProxy: true,
	});

	_bot.onMention = async (_session, message) => {
		await message.reply(
			text`Hi! I'm a bot that tracks news article edits. Follow me to see diffs in your feed.`
		);
	};

	return _bot;
}

// Force bot to reload profile from disk and broadcast update to followers
export async function reloadBotProfile(): Promise<void> {
	_bot = undefined; // Force re-creation on next getBot() call
	_botFetch = undefined;
	const bot = getBot();
	const origin = process.env.BOT_ORIGIN || process.env.ORIGIN || "https://localhost";

	// Broadcast profile update to all followers (Botkit 0.4.0+)
	try {
		const session = bot.getSession(origin);
		await session.republishProfile();
		console.log('Bot profile reloaded and Update broadcast to followers');
	} catch (err: any) {
		console.error('Bot profile reloaded but broadcast failed:', err.message);
	}
}

// Get a session for publishing
export function getBotSession(): Session<void> {
	const origin = process.env.BOT_ORIGIN || process.env.ORIGIN || "https://localhost";
	return getBot().getSession(origin);
}

// Find a published message by its URI in the bot's outbox
async function findOutboxMessage(session: Session<void>, uri: string) {
	for await (const msg of session.getOutbox()) {
		if (msg.id?.href === uri) return msg;
	}
	return undefined;
}

// Publish a diff to the fediverse
export async function publishDiff(params: {
	articleTitle: string;
	articleUrl: string;
	feedName: string;
	titleChanged: boolean;
	contentChanged: boolean;
	charsAdded: number;
	charsRemoved: number;
	imageUrl: string;
	diffPageUrl: string;
	archiveUrl?: string;
	prefix?: string;
	suffix?: string;
	replyToId?: string;
}): Promise<{ id: string }> {
	const session = getBotSession();

	const changes: string[] = [];
	if (params.titleChanged) changes.push("headline");
	if (params.contentChanged) changes.push("content");
	const changeDesc = changes.join(" & ") || "article";

	const stats = `+${params.charsAdded} / -${params.charsRemoved} chars`;

	const prefix = params.prefix ? `${params.prefix} ` : '';
	const changeText = `${prefix}${changeDesc.charAt(0).toUpperCase() + changeDesc.slice(1)} changed in "${params.articleTitle}" (${params.feedName})`;

	const links = [
		link("View diff", params.diffPageUrl),
		link("Original", params.articleUrl),
		params.archiveUrl ? link("Archived", params.archiveUrl) : null
	].filter(Boolean);

	const suffixText = params.suffix ? text`

${params.suffix}` : text``;

	const messageText: Text<'block', void> = text`${changeText}

${stats}

${links[0]}${links[1] ? text` · ${links[1]}` : text``}${links[2] ? text` · ${links[2]}` : text``}${suffixText}`;

	const attachments = [
		new Image({
			mediaType: "image/png",
			url: new URL(params.imageUrl),
			name: `Diff showing ${changeDesc} changes in "${params.articleTitle}"`,
			width: 800,
			height: 418
		})
	];

	const publishOptions = { attachments, visibility: "public" as const };

	let message;
	if (params.replyToId) {
		const parent = await findOutboxMessage(session, params.replyToId);
		if (parent) {
			message = await parent.reply(messageText, publishOptions);
			console.log(`ActivityPub: replied to ${params.replyToId}`);
		}
	}

	// Fallback: publish as root post if no parent found
	if (!message) {
		message = await session.publish(messageText, publishOptions);
	}

	return { id: message.id!.href };
}

// Start the bot HTTP server (called from start.sh, not at import time)
export function startBotServer() {
	getBot(); // ensure initial bot is created
	const BOT_PORT = Number(process.env.BOT_PORT) || 8001;

	const server = createServer(async (req, res) => {
		const url = new URL(req.url || "/", `http://${req.headers.host}`);

		const headers = new Headers();
		for (const [key, value] of Object.entries(req.headers)) {
			if (value) headers.set(key, Array.isArray(value) ? value[0] : value);
		}

		const request = new Request(url.toString(), {
			method: req.method,
			headers,
			body: req.method !== "GET" && req.method !== "HEAD"
				? await new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
					const chunks: Buffer[] = [];
					req.on("data", (chunk: Buffer) => chunks.push(chunk));
					req.on("end", () => resolve(Buffer.concat(chunks)));
				})
				: undefined
		});

		try {
			const response = await getBot().fetch(request);

			res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
			if (response.body) {
				const reader = response.body.getReader();
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					res.write(value);
				}
			}
			res.end();
		} catch (err) {
			console.error("Bot request error:", err);
			res.writeHead(500);
			res.end("Internal Server Error");
		}
	});

	server.listen(BOT_PORT, () => {
		console.log(`ActivityPub bot listening on port ${BOT_PORT}`);
	});
}

// If run directly (not imported), start the server
const isMainModule = process.argv[1]?.includes('bot/index');
if (isMainModule) {
	startBotServer();
}
