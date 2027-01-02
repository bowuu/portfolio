import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { API_JSON_SECURITY_HEADERS, methodNotAllowedResponse } from '../../lib/apiSecurity';
import { computeEpochHash, isLikelyBot, normalizeIpForHash, sha256Hex, type CloudflareBotInfo } from '../../lib/visitorHash';

export const prerender = false;

// Baseline fallback count for local development when D1 is not bound
const BASELINE_COUNT = 100;

// 30-day rolling deduplication window (in ms) so repeat visits and multi-device
// testing on the same network don't re-increment every UTC midnight.
const EPOCH_DAYS = 30;
const EPOCH_MS = EPOCH_DAYS * 86_400_000;

// Only allow live counter increments on production hostnames (preview/staging stays read-only)
const PRODUCTION_HOSTS = new Set(['brob.uk', 'www.brob.uk']);

interface CounterEnv extends Partial<Env> {
	VISITOR_SALT?: string;
	OWNER_IP_HASHES?: string;
}

let tablesEnsured = false;

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: API_JSON_SECURITY_HEADERS,
	});
}

function getRuntimeEnv(): CounterEnv | undefined {
	try {
		return env as CounterEnv | undefined;
	} catch {
		return undefined;
	}
}

function getEnvVar(key: 'VISITOR_SALT' | 'OWNER_IP_HASHES'): string | undefined {
	const value = getRuntimeEnv()?.[key];
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function getDB(): D1Database | undefined {
	return getRuntimeEnv()?.DB;
}

function getVisitorSalt(hostname: string): string | null {
	const secret = getEnvVar('VISITOR_SALT');
	if (secret) return secret;
	if (PRODUCTION_HOSTS.has(hostname)) {
		console.error(JSON.stringify({ message: 'VISITOR_SALT Worker secret is missing in production; failing closed', hostname }));
		return null;
	}
	return 'brob-local-dev-salt';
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
	} catch (err: unknown) {
		if (isMissingTableError(err)) {
			tablesEnsured = false;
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
	} catch (err: unknown) {
		console.error(JSON.stringify({ message: 'Failed to read visitor count from D1', error: err instanceof Error ? err.message : String(err) }));
		return jsonResponse({ error: 'Database read error' }, 503);
	}
};

// POST: Increment visitor count after verified human interaction with 30-day network-level salted hash deduplication
export const POST: APIRoute = async ({ request, locals }) => {
	const cf = (request as Request & { cf?: Partial<IncomingRequestCfProperties> & CloudflareBotInfo }).cf;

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

		// Fail closed on production if VISITOR_SALT secret is absent (never persist weak-salted hashes)
		const salt = getVisitorSalt(hostname);
		if (!salt) {
			return jsonResponse({ error: 'Counter secret unavailable' }, 503);
		}

		// Extract and normalize connection IP (prefer Cloudflare's verified cf-connecting-ip edge header)
		const cfIp = request.headers.get('cf-connecting-ip')?.trim();
		const candidateIp = cfIp ||
			(request.headers.get('x-forwarded-for')?.split(',')[0].trim()) ||
			'127.0.0.1';
		const rawIp = candidateIp.length > 128 ? 'invalid' : candidateIp;
		const normalizedIp = normalizeIpForHash(rawIp);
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
			const purgePromise = db.prepare(`DELETE FROM daily_visitors WHERE day <= ?1;`).bind(today).run().catch((err: unknown) => {
				console.error(JSON.stringify({
					message: 'Failed to purge expired daily_visitors hashes',
					error: err instanceof Error ? err.message : String(err),
				}));
			});
			const ctx = locals?.cfContext;
			if (ctx && typeof ctx.waitUntil === 'function') {
				ctx.waitUntil(purgePromise);
			} else {
				await purgePromise;
			}
		}

		return jsonResponse({ count });
	} catch (err: unknown) {
		console.error(JSON.stringify({ message: 'Failed to process visitor count in D1', error: err instanceof Error ? err.message : String(err) }));
		return jsonResponse({ error: 'Database write error' }, 503);
	}
};

export const HEAD: APIRoute = async () =>
	new Response(null, { status: 200, headers: API_JSON_SECURITY_HEADERS });
export const ALL: APIRoute = async () => methodNotAllowedResponse(['GET', 'HEAD', 'POST']);
