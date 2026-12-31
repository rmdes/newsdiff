import { RedisKvStore } from "@fedify/redis";

// Fedify caches the public key of every remote account that sends a signed
// message, with no expiry: tens of thousands of keys on a small instance.
// A key that is needed again is simply fetched again.
const KEY_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

export class ExpiringKeyCacheStore extends RedisKvStore {
	override set(...args: Parameters<RedisKvStore['set']>): Promise<void> {
		const [key, value, options] = args;
		const isCachedKey = key[0] === '_fedify' && key[1] === 'publicKey';
		if (!isCachedKey || options?.ttl != null) return super.set(key, value, options);
		// Only total("second") is read from the ttl.
		const ttl = { total: () => KEY_CACHE_TTL_SECONDS } as unknown as NonNullable<typeof options>['ttl'];
		return super.set(key, value, { ...options, ttl });
	}
}
