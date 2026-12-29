import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * The corpus: raw article pages from many news outlets, fetched in rounds.
 *
 *   <CORPUS_DIR>/<collection>/urls.json                      which articles the collection follows
 *   <CORPUS_DIR>/<collection>/rounds/<timestamp>/<outlet>/<n>.html
 *   <CORPUS_DIR>/<collection>/labels.json                    human verdicts (optional)
 *
 * It holds publishers' pages, so it stays on this machine: CORPUS_DIR defaults
 * to .corpus/ (git-ignored).
 */
export const CORPUS_DIR = resolve(process.env.CORPUS_DIR || '.corpus');

export type UrlMap = Record<string, string[]>;

export const collectionDir = (collection: string) => join(CORPUS_DIR, collection);

export function listRounds(collection: string): string[] {
	const dir = join(collectionDir(collection), 'rounds');
	return existsSync(dir) ? readdirSync(dir).sort() : [];
}

export function readJson<T>(path: string, fallback: T): T {
	return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback;
}

/** `--name=value` and bare `--name` flags; everything else is positional. */
export function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string> } {
	const flags: Record<string, string> = {};
	const positional: string[] = [];
	for (const arg of argv) {
		const match = arg.match(/^--([^=]+)(?:=(.*))?$/);
		if (match) flags[match[1]] = match[2] ?? 'true';
		else positional.push(arg);
	}
	return { positional, flags };
}
