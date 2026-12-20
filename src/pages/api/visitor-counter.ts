import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { computeEpochHash, isLikelyBot, normalizeIpForHash, sha256Hex } from '../../lib/visitorHash';

export const prerender = false;

// Baseline fallback count for local development when D1 is not bound
const BASELINE_COUNT = 100;

// 30-day rolling deduplication window (in ms) so repeat visits and multi-device
// testing on the same network don't re-increment every UTC midnight.
const EPOCH_DAYS = 30;
const EPOCH_MS = EPOCH_DAYS * 86_400_000;

// Only allow live counter increments on production hostnames (preview/staging stays read-only)
const PRODUCTION_HOSTS = new Set(['brob.uk', 'www.brob.uk']);

let tablesEnsured = false;
let saltWarningLogged = false;

const NO_STORE_JSON_HEADERS = {
	'Content-Type': 'application/json',
	'Cache-Control': 'no-store, no-cache, must-revalidate',
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'DENY',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
} as const;

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: NO_STORE_JSON_HEADERS,
	});
}

function getEnvVar(key: string): string | undefined {
	try {
		const value = (env as unknown as Record<string, unknown> | undefined)?.[key];
		return typeof value === 'string' ? value : undefined;
	} catch (_) {
		return undefined;
	}
}

function getDB(): D1Database | undefined {
	try {
		return (env as Env | undefined)?.DB;
	} catch (_) {
		return undefined;
	}
}

function getVisitorSalt(hostname?: string): string {
	const secret = getEnvVar('VISITOR_SALT');
	if (!secret && hostname && PRODUCTION_HOSTS.has(hostname) && !saltWarningLogged) {
		saltWarningLogged = true;
		console.warn(JSON.stringify({ message: 'VISITOR_SALT Worker secret is not configured in production; using fallback salt' }));
	}
	return secret || 'brob-local-dev-salt';
}

function getOwnerIpHashes(): Set<string> {
	const raw = getEnvVar('OWNER_IP_HASHES') || '';
	if (!raw) return new Set();
	return new Set(
		raw
			.split(/[\s,]+/)
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean)
	);
}

async function ensureTables(db: D1Database): Promise<void> {
	if (tablesEnsured) return;
	await db.batch([
		db.prepare(`
			CREATE TABLE IF NOT EXISTS site_counter (
				id TEXT PRIMARY KEY,
				count INTEGER NOT NULL DEFAULT 0
			);
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS daily_visitors (
				hash TEXT PRIMARY KEY,
				day TEXT NOT NULL
			);
		`),
		db.prepare(`
			CREATE INDEX IF NOT EXISTS idx_daily_visitors_day ON daily_visitors (day);
		`),
	]);
	tablesEnsured = true;
}

function isMissingTableError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message : String(err);
	return /no such table/i.test(msg);
}

async function withTablesEnsured<T>(db: D1Database, op: () => Promise<T>): Promise<T> {
	try {
		return await op();
	} catch (err) {
		if (!tablesEnsured && isMissingTableError(err)) {
			await ensureTables(db);
			return await op();
		}
		throw err;
	}
}

// GET: Read current visitor count without incrementing
export const GET: APIRoute = async () => {
	const db = getDB();

	if (!db) {
		return jsonResponse({ count: BASELINE_COUNT, mode: 'local' });
	}

	try {
		const count = await withTablesEnsured(db, async () => {
			const row = await db.prepare(`SELECT count FROM site_counter WHERE id = 'visitors'`).first<{ count: number }>();
			return row ? row.count : BASELINE_COUNT;
		});

		return jsonResponse({ count });
	} catch (err: any) {
		console.error(JSON.stringify({ message: 'Failed to read visitor count from D1', error: err instanceof Error ? err.message : String(err) }));
		return jsonResponse({ error: 'Database read error' }, 503);
	}
};

// POST: Increment visitor count after verified human interaction with 30-day network-level salted hash deduplication
export const POST: APIRoute = async ({ request, locals }) => {
	const cf = (request as Request & { cf?: Record<string, any> }).cf || {};

	// 1. Filter bots and automated scrapers
	if (isLikelyBot(request, cf)) {
		return jsonResponse({ status: 'ignored', reason: 'automated_agent' });
	}

	// 2. Enforce same-origin POST requests on production before touching D1
	const reqUrl = new URL(request.url);
	const hostname = reqUrl.hostname.toLowerCase();
	const originHeader = request.headers.get('origin');
	const secFetchSite = request.headers.get('sec-fetch-site')?.toLowerCase();

	if (originHeader) {
		try {
			const parsedOrigin = new URL(originHeader);
			const originMatches = PRODUCTION_HOSTS.has(hostname)
				? parsedOrigin.origin === reqUrl.origin
				: parsedOrigin.hostname.toLowerCase() === hostname;
			if (!originMatches) {
				return jsonResponse({ status: 'ignored', reason: 'cross_origin' }, 403);
			}
		} catch {
			return jsonResponse({ status: 'ignored', reason: 'invalid_origin' }, 403);
		}
	} else if (PRODUCTION_HOSTS.has(hostname) && secFetchSite !== 'same-origin') {
		return jsonResponse({ status: 'ignored', reason: 'missing_origin' }, 403);
	}

	const db = getDB();

	if (!db) {
		return jsonResponse({ count: BASELINE_COUNT + 1, mode: 'local' });
	}

	try {
		if (!PRODUCTION_HOSTS.has(hostname)) {
			const count = await withTablesEnsured(db, async () => {
				const row = await db.prepare(`SELECT count FROM site_counter WHERE id = 'visitors'`).first<{ count: number }>();
				return row ? row.count : BASELINE_COUNT;
			});
			return jsonResponse({ count, mode: 'preview' });
		}

		// Extract and normalize connection IP (prefer Cloudflare's verified cf-connecting-ip edge header)
		const cfIp = request.headers.get('cf-connecting-ip');
		const rawIp = cfIp ||
			(request.headers.get('x-forwarded-for')?.split(',')[0].trim()) ||
			'127.0.0.1';
		const normalizedIp = normalizeIpForHash(rawIp);
		const salt = getVisitorSalt(hostname);
		const ownerHashes = getOwnerIpHashes();
		const now = Date.now();
		const epochIndex = Math.floor(now / EPOCH_MS);
		const today = new Date(now).toISOString().slice(0, 10);
		const expiresOn = new Date((epochIndex + 1) * EPOCH_MS).toISOString().slice(0, 10);

		const { count, shouldPurge } = await withTablesEnsured(db, async () => {
			// 3. Optional zero-plaintext-IP owner exclusion via hashed Worker secret (OWNER_IP_HASHES)
			if (ownerHashes.size > 0) {
				const ownerCheckHash = await sha256Hex(`${normalizedIp}::${salt}`);
				if (ownerHashes.has(ownerCheckHash)) {
					const row = await db.prepare(`SELECT count FROM site_counter WHERE id = 'visitors'`).first<{ count: number }>();
					return { count: row ? row.count : BASELINE_COUNT, shouldPurge: false };
				}
			}

			// 4. Compute 30-day rolling epoch hash (with expiry date stored in `day` for schema-compatible cleanup)
			const epochHash = await computeEpochHash(normalizedIp, String(epochIndex), salt);

			// Single transactional D1 batch: insert dedup hash, conditionally increment counter if newly inserted, and read final count.
			const batchResults = await db.batch([
				db.prepare(`INSERT OR IGNORE INTO daily_visitors (hash, day) VALUES (?1, ?2);`).bind(epochHash, expiresOn),
				db.prepare(
					`INSERT INTO site_counter (id, count)
					 SELECT 'visitors', ?1
					 WHERE changes() > 0
					 ON CONFLICT(id) DO UPDATE SET count = count + 1;`
				).bind(BASELINE_COUNT + 1),
				db.prepare(`SELECT count FROM site_counter WHERE id = 'visitors';`),
			]);

			const inserted = Boolean(batchResults[0]?.meta?.changes && batchResults[0].meta.changes > 0);
			const row = (batchResults[2]?.results?.[0] as { count?: number } | undefined) ?? null;
			return {
				count: typeof row?.count === 'number' ? row.count : BASELINE_COUNT,
				shouldPurge: inserted,
			};
		});

		if (shouldPurge) {
			const purgePromise = db.prepare(`DELETE FROM daily_visitors WHERE day <= ?1;`).bind(today).run().catch(() => {});
			const ctx = locals?.cfContext;
			if (ctx && typeof ctx.waitUntil === 'function') {
				ctx.waitUntil(purgePromise);
			} else {
				await purgePromise;
			}
		}

		return jsonResponse({ count });
	} catch (err: any) {
		console.error(JSON.stringify({ message: 'Failed to process visitor count in D1', error: err instanceof Error ? err.message : String(err) }));
		return jsonResponse({ error: 'Database write error' }, 503);
	}
};
