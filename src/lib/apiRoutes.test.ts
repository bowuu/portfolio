import fs from 'node:fs';
import path from 'node:path';
import type { APIContext } from 'astro';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockEnv: Record<string, unknown> = {};

vi.mock('cloudflare:workers', () => ({
	env: mockEnv,
}));

interface MockD1Handlers {
	onBatch?: (stmts: unknown[]) => unknown[] | Promise<unknown[]>;
	onFirst?: (sql: string, bindings: unknown[]) => unknown;
	onRun?: (sql: string, bindings: unknown[]) => { meta?: { changes?: number } } | Promise<{ meta?: { changes?: number } }>;
}

function asContext(partial: { request?: Request; locals?: Record<string, unknown> }): APIContext {
	return partial as unknown as APIContext;
}

function createMockD1(handlers: MockD1Handlers = {}): D1Database {
	const db = {
		prepare(sql: string) {
			let bindings: unknown[] = [];
			const stmt = {
				sql,
				get bindings() {
					return bindings;
				},
				bind(...args: unknown[]) {
					bindings = args;
					return stmt;
				},
				async first<T = unknown>(): Promise<T | null> {
					if (handlers.onFirst) {
						return (await handlers.onFirst(sql, bindings)) as T | null;
					}
					return null;
				},
				async run() {
					if (handlers.onRun) {
						return await handlers.onRun(sql, bindings);
					}
					return { meta: { changes: 0 } };
				},
			};
			return stmt;
		},
		async batch(stmts: unknown[]) {
			if (handlers.onBatch) {
				return await handlers.onBatch(stmts);
			}
			return stmts.map(() => ({ success: true }));
		},
	};
	return db as unknown as D1Database;
}

describe('API routes', () => {
	beforeEach(() => {
		vi.resetModules();
		vi.restoreAllMocks();
		for (const key of Object.keys(mockEnv)) {
			delete mockEnv[key];
		}
	});

	it('GET, HEAD, and unsupported methods on /api/ping enforce security headers and 405 + Allow', async () => {
		const { GET, HEAD, ALL } = await import('../pages/api/ping');
		const getRes = await GET(asContext({}));
		const headRes = await HEAD(asContext({}));
		for (const res of [getRes, headRes]) {
			expect(res.status).toBe(204);
			expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
			expect(res.headers.get('X-Frame-Options')).toBe('DENY');
			expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
			expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
			expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
			expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=31536000');
			expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
			expect(res.headers.get('Cache-Control')).toContain('no-store');
			expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
			expect(res.headers.get('Timing-Allow-Origin')).toBe('*');
		}
		const badMethod = await ALL(asContext({}));
		expect(badMethod.status).toBe(405);
		expect(badMethod.headers.get('Allow')).toBe('GET, HEAD');
		expect(badMethod.headers.get('Cache-Control')).toContain('no-store');
		expect(badMethod.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
		expect(badMethod.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
		expect(badMethod.headers.get('X-Robots-Tag')).toBe('noindex');
		expect(await badMethod.json()).toEqual({ error: 'Method not allowed' });
	});

	it('GET /api/visitor-info maps Cloudflare metadata, security headers, and loopback IPs', async () => {
		const { GET, HEAD, ALL } = await import('../pages/api/visitor-info');
		const req = new Request('https://brob.uk/api/visitor-info', {
			headers: {
				'cf-connecting-ip': '::1',
				'cf-ray': 'abc123-IAD',
				'user-agent': 'VitestBrowser/1.0',
			},
		}) as Request & { cf?: Record<string, unknown> };
		req.cf = {
			city: 'Ashburn',
			region: 'VA',
			country: 'US',
			colo: 'IAD',
			asn: 13335,
			asOrganization: 'Cloudflare',
			httpProtocol: 'HTTP/3',
		};

		const res = await GET(asContext({ request: req }));
		expect(res.status).toBe(200);
		expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(res.headers.get('X-Frame-Options')).toBe('DENY');
		expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
		expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
		expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=31536000');
		expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
		expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');

		const body = (await res.json()) as Record<string, unknown>;
		expect(body.ip).toBe('127.0.0.1 (Localhost)');
		expect(body.coloCode).toBe('IAD');
		expect(body.isp).toBe('Cloudflare');
		expect(body.protocol).toBe('HTTP/3');

		// Whitespace cf-connecting-ip fallback, oversized header clamping, and bad cf-ray
		const dirtyReq = new Request('https://brob.uk/api/visitor-info', {
			headers: {
				'cf-connecting-ip': '   ',
				'x-forwarded-for': '203.0.113.7, 10.0.0.1',
				'cf-ray': 'invalid-ray-no-iata',
				'user-agent': 'BadAgent' + 'X'.repeat(1200),
			},
		});
		const dirtyRes = await GET(asContext({ request: dirtyReq }));
		const dirtyBody = (await dirtyRes.json()) as Record<string, unknown>;
		expect(dirtyBody.ip).toBe('203.0.113.7');
		expect(dirtyBody.coloCode).toBe('');
		expect(dirtyBody.colo).toBe('Cloudflare Edge Node');
		expect(String(dirtyBody.userAgent).length).toBe(512);

		// Control-char stripping when a runtime supplies raw control bytes in headers
		const ctrlHeaders = new Map<string, string>([['user-agent', 'Bad\u0000Agent\u0007\u007f/1.0']]);
		const ctrlRes = await GET(asContext({ request: { headers: { get: (k: string) => ctrlHeaders.get(k) ?? null } } as unknown as Request }));
		const ctrlBody = (await ctrlRes.json()) as Record<string, unknown>;
		expect(ctrlBody.userAgent).toBe('BadAgent/1.0');

		const headRes = await HEAD(asContext({}));
		expect(headRes.status).toBe(200);
		expect(headRes.headers.get('Cache-Control')).toContain('no-store');
		expect(headRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");

		const badMethod = await ALL(asContext({}));
		expect(badMethod.status).toBe(405);
		expect(badMethod.headers.get('Allow')).toBe('GET, HEAD');
		expect(badMethod.headers.get('Cache-Control')).toContain('no-store');
		expect(badMethod.headers.get('X-Robots-Tag')).toBe('noindex');
	});

	it('GET /api/visitor-counter falls back locally, self-heals missing tables, and returns 503 on D1 errors', async () => {
		const mod = await import('../pages/api/visitor-counter');
		const localRes = await mod.GET(asContext({}));
		expect(localRes.status).toBe(200);
		expect(localRes.headers.get('Strict-Transport-Security')).toContain('max-age=31536000');
		expect(localRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
		expect(localRes.headers.get('X-Robots-Tag')).toBe('noindex');
		expect(localRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
		expect(await localRes.json()).toEqual({ count: 100, mode: 'local' });

		vi.resetModules();
		let selectCalls = 0;
		let batchCalls = 0;
		mockEnv.DB = createMockD1({
			onFirst() {
				selectCalls++;
				if (selectCalls === 1) {
					throw new Error('no such table: site_counter');
				}
				return { count: 256 };
			},
			onBatch(stmts) {
				batchCalls++;
				return stmts.map(() => ({ success: true }));
			},
		});

		const modWithDb = await import('../pages/api/visitor-counter');
		const dbRes = await modWithDb.GET(asContext({}));
		expect(dbRes.status).toBe(200);
		expect(dbRes.headers.get('X-Frame-Options')).toBe('DENY');
		expect(await dbRes.json()).toEqual({ count: 256 });
		expect(batchCalls).toBe(1);
		expect(selectCalls).toBe(2);

		vi.resetModules();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mockEnv.DB = createMockD1({
			onFirst() {
				throw new Error('D1 offline');
			},
		});
		const errMod = await import('../pages/api/visitor-counter');
		const errRes = await errMod.GET(asContext({}));
		expect(errRes.status).toBe(503);
		expect(await errRes.json()).toEqual({ error: 'Database read error' });
		expect(errSpy).toHaveBeenCalledTimes(1);
	});

	it('POST /api/visitor-counter rejects bots, cross-origin, and invalid origin before querying D1', async () => {
		const { POST } = await import('../pages/api/visitor-counter');

		const botReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: { 'user-agent': 'curl/8.5.0', origin: 'https://brob.uk' },
		});
		const botRes = await POST(asContext({ request: botReq, locals: {} }));
		expect(botRes.status).toBe(200);
		expect(await botRes.json()).toEqual({ status: 'ignored', reason: 'automated_agent' });

		const xOriginReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: { 'user-agent': 'Mozilla/5.0 Chrome/130.0', origin: 'https://evil.example' },
		});
		const xOriginRes = await POST(asContext({ request: xOriginReq, locals: {} }));
		expect(xOriginRes.status).toBe(403);
		expect(await xOriginRes.json()).toEqual({ status: 'ignored', reason: 'cross_origin' });

		const xSchemeReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: { 'user-agent': 'Mozilla/5.0 Chrome/130.0', origin: 'http://brob.uk' },
		});
		const xSchemeRes = await POST(asContext({ request: xSchemeReq, locals: {} }));
		expect(xSchemeRes.status).toBe(403);
		expect(await xSchemeRes.json()).toEqual({ status: 'ignored', reason: 'cross_origin' });

		const invalidOriginReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: { 'user-agent': 'Mozilla/5.0 Chrome/130.0', origin: 'not-a-valid-url' },
		});
		const invalidOriginRes = await POST(asContext({ request: invalidOriginReq, locals: {} }));
		expect(invalidOriginRes.status).toBe(403);
		expect(await invalidOriginRes.json()).toEqual({ status: 'ignored', reason: 'invalid_origin' });

		const noOriginProdReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: { 'user-agent': 'Mozilla/5.0 Chrome/130.0', 'sec-fetch-site': 'cross-site' },
		});
		const noOriginRes = await POST(asContext({ request: noOriginProdReq, locals: {} }));
		expect(noOriginRes.status).toBe(403);
		expect(await noOriginRes.json()).toEqual({ status: 'ignored', reason: 'missing_origin' });
	});

	it('POST /api/visitor-counter fails closed in production when VISITOR_SALT is missing', async () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const batchSpy = vi.fn();
		mockEnv.DB = createMockD1({ onBatch: batchSpy });
		const { POST } = await import('../pages/api/visitor-counter');

		const req = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/135.0',
				'cf-connecting-ip': '203.0.113.9',
				origin: 'https://brob.uk',
			},
		});
		const res = await POST(asContext({ request: req, locals: {} }));
		expect(res.status).toBe(503);
		expect(res.headers.get('Cache-Control')).toContain('no-store');
		expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
		expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
		expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
		expect(await res.json()).toEqual({ error: 'Counter secret unavailable' });
		expect(batchSpy).not.toHaveBeenCalled();
		expect(errSpy).toHaveBeenCalledTimes(1);
	});

	it('POST /api/visitor-counter keeps preview read-only, seeds empty DB, and logs purge errors', async () => {
		mockEnv.DB = createMockD1({ onFirst: () => ({ count: 144 }) });
		const { POST } = await import('../pages/api/visitor-counter');

		const previewReq = new Request('https://preview.brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: { 'user-agent': 'Mozilla/5.0 Chrome/130.0', origin: 'https://preview.brob.uk' },
		});
		const previewRes = await POST(asContext({ request: previewReq, locals: {} }));
		expect(previewRes.status).toBe(200);
		expect(await previewRes.json()).toEqual({ count: 144, mode: 'preview' });

		vi.resetModules();
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const seenHashes = new Set<string>();
		let count: number | null = null;
		let purgeSqlCount = 0;
		let batchCallCount = 0;

		mockEnv.VISITOR_SALT = 'unit-test-salt';
		mockEnv.DB = createMockD1({
			onBatch(stmts) {
				batchCallCount++;
				const list = stmts as Array<{ sql: string; bindings: unknown[] }>;
				let lastChanges = 0;
				return list.map((s) => {
					if (s.sql.startsWith('INSERT OR IGNORE INTO daily_visitors')) {
						const hash = String(s.bindings[0]);
						if (seenHashes.has(hash)) {
							lastChanges = 0;
							return { success: true, meta: { changes: 0 } };
						}
						seenHashes.add(hash);
						lastChanges = 1;
						return { success: true, meta: { changes: 1 } };
					}
					if (s.sql.includes('WHERE changes() > 0')) {
						if (lastChanges > 0) {
							count = count === null ? Number(s.bindings[0]) : count + 1;
							return { success: true, meta: { changes: 1 } };
						}
						return { success: true, meta: { changes: 0 } };
					}
					if (s.sql.startsWith('SELECT count FROM site_counter')) {
						return { success: true, results: count === null ? [] : [{ count }] };
					}
					return { success: true };
				});
			},
			onRun(sql) {
				if (sql.startsWith('DELETE FROM daily_visitors')) {
					purgeSqlCount++;
					throw new Error('purge failed');
				}
				return { meta: { changes: 0 } };
			},
		});

		const prodMod = await import('../pages/api/visitor-counter');
		const waitUntil = vi.fn((p: Promise<unknown>) => p);
		const makeProdReq = () =>
			new Request('https://brob.uk/api/visitor-counter', {
				method: 'POST',
				headers: {
					'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/135.0',
					'cf-connecting-ip': '203.0.113.9',
					origin: 'https://brob.uk',
				},
			});

		// Empty counter seeds to BASELINE_COUNT + 1 = 101; purge error is logged instead of swallowed
		const firstVisit = await prodMod.POST(asContext({
			request: makeProdReq(),
			locals: { cfContext: { waitUntil } },
		}));
		expect(await firstVisit.json()).toEqual({ count: 101 });
		expect(batchCallCount).toBe(1);
		expect(waitUntil).toHaveBeenCalledTimes(1);
		await Promise.all(waitUntil.mock.calls.map((c) => c[0]));
		expect(purgeSqlCount).toBe(1);
		expect(errSpy).toHaveBeenCalledTimes(1);

		const repeatVisit = await prodMod.POST(asContext({
			request: makeProdReq(),
			locals: { cfContext: { waitUntil } },
		}));
		expect(await repeatVisit.json()).toEqual({ count: 101 });
		expect(batchCallCount).toBe(2);
		expect(waitUntil).toHaveBeenCalledTimes(1);
	});

	it('POST /api/visitor-counter skips incrementing for OWNER_IP_HASHES', async () => {
		const { normalizeIpForHash, sha256Hex } = await import('./visitorHash');
		const ownerHash = await sha256Hex(`${normalizeIpForHash('198.51.100.7')}::owner-salt`);

		mockEnv.VISITOR_SALT = 'owner-salt';
		mockEnv.OWNER_IP_HASHES = ownerHash;
		const runSpy = vi.fn();
		mockEnv.DB = createMockD1({
			onRun: runSpy,
			onFirst: () => ({ count: 312 }),
		});

		const { POST } = await import('../pages/api/visitor-counter');
		const req = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 Chrome/130.0',
				'cf-connecting-ip': '198.51.100.7',
				'sec-fetch-site': 'same-origin',
			},
		});
		const res = await POST(asContext({ request: req, locals: {} }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ count: 312 });
		expect(runSpy).not.toHaveBeenCalled();
	});

	it('POST /api/visitor-counter ignores whitespace-only cf-connecting-ip and falls back to x-forwarded-for', async () => {
		const { normalizeIpForHash, sha256Hex } = await import('./visitorHash');
		const ownerHash = await sha256Hex(`${normalizeIpForHash('203.0.113.42')}::owner-salt`);

		mockEnv.VISITOR_SALT = 'owner-salt';
		mockEnv.OWNER_IP_HASHES = ownerHash;
		const batchSpy = vi.fn();
		mockEnv.DB = createMockD1({
			onBatch: batchSpy,
			onFirst: () => ({ count: 400 }),
		});

		const { POST } = await import('../pages/api/visitor-counter');
		const req = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 Chrome/130.0',
				'cf-connecting-ip': '   ',
				'x-forwarded-for': '203.0.113.42, 10.0.0.1',
				'sec-fetch-site': 'same-origin',
			},
		});
		const res = await POST(asContext({ request: req, locals: {} }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ count: 400 });
		expect(batchSpy).not.toHaveBeenCalled();
	});

	it('HEAD & ALL /api/visitor-counter and oversized cf-connecting-ip behave safely without leaking IPs', async () => {
		mockEnv.VISITOR_SALT = 'unit-test-salt';
		const seenHashes: string[] = [];
		mockEnv.DB = createMockD1({
			onBatch(stmts) {
				const list = stmts as Array<{ sql: string; bindings: unknown[] }>;
				for (const s of list) {
					if (s.sql.startsWith('INSERT OR IGNORE')) seenHashes.push(String(s.bindings[0]));
				}
				return [
					{ success: true, meta: { changes: 0 } },
					{ success: true, meta: { changes: 0 } },
					{ success: true, results: [{ count: 150 }] },
				];
			},
		});
		const { HEAD, ALL, POST } = await import('../pages/api/visitor-counter');
		const headRes = await HEAD(asContext({}));
		expect(headRes.status).toBe(200);
		expect(headRes.headers.get('Cache-Control')).toContain('no-store');
		expect(headRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");

		const badMethod = await ALL(asContext({}));
		expect(badMethod.status).toBe(405);
		expect(badMethod.headers.get('Allow')).toBe('GET, HEAD, POST');
		expect(badMethod.headers.get('Cache-Control')).toContain('no-store');
		expect(badMethod.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');

		const hugeIp = '9'.repeat(5000);
		const req = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 Chrome/130.0',
				'cf-connecting-ip': hugeIp,
				origin: 'https://brob.uk',
			},
		});
		const res = await POST(asContext({ request: req, locals: {} }));
		const bodyText = await res.text();
		expect(res.status).toBe(200);
		expect(bodyText).not.toContain('99999');
		expect(seenHashes[0]).toMatch(/^[a-f0-9]{64}$/);
	});
});

describe('public/_headers security & caching invariants', () => {
	it('keeps CSP free of unsafe-eval and avoids overlapping /models/* Cache-Control rules', () => {
		const raw = fs.readFileSync(path.resolve(process.cwd(), 'public/_headers'), 'utf8');
		expect(raw).toMatch(/Content-Security-Policy:.*'wasm-unsafe-eval'/);
		expect(raw).not.toContain("'unsafe-eval'");
		expect(raw).toContain('fullscreen=(self)');
		expect(raw).toContain('midi=()');
		expect(raw).toContain('magnetometer=()');
		expect(raw).not.toMatch(/^\/api\//m);
		expect(raw).not.toMatch(/^\/models\/\*$/m);
		expect(raw).toMatch(/^\/models\/manifest\.json$/m);
		expect(raw).toMatch(/^\/models\/\*\.bin$/m);
		expect(raw).toMatch(/^\/models\/\*\.stp$/m);
		expect(raw).toMatch(/^\/fonts\/\*\r?\n\s+Cache-Control: public, max-age=31536000/m);
		expect(raw).toMatch(/^\/dog\.webp\r?\n\s+Cache-Control: public, max-age=2592000/m);
	});
});
