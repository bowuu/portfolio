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
		for (const key of Object.keys(mockEnv)) {
			delete mockEnv[key];
		}
	});

	it('GET /api/ping returns 204 with no-store & hardening headers', async () => {
		const { GET } = await import('../pages/api/ping');
		const res = await GET({} as any);
		expect(res.status).toBe(204);
		expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
		expect(res.headers.get('Cache-Control')).toContain('no-store');
		expect(res.headers.get('Timing-Allow-Origin')).toBe('*');
	});

	it('GET /api/visitor-info maps Cloudflare metadata and normalizes loopback IPs', async () => {
		const { GET } = await import('../pages/api/visitor-info');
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

		const res = await GET({ request: req } as any);
		expect(res.status).toBe(200);
		expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(res.headers.get('X-Frame-Options')).toBe('DENY');
		expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');

		const body = (await res.json()) as Record<string, unknown>;
		expect(body.ip).toBe('127.0.0.1 (Localhost)');
		expect(body.coloCode).toBe('IAD');
		expect(body.isp).toBe('Cloudflare');
		expect(body.protocol).toBe('HTTP/3');
	});

	it('GET /api/visitor-counter falls back cleanly without D1 and creates missing tables with D1', async () => {
		const mod = await import('../pages/api/visitor-counter');
		const localRes = await mod.GET({} as any);
		expect(localRes.status).toBe(200);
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
		const dbRes = await modWithDb.GET({} as any);
		expect(dbRes.status).toBe(200);
		expect(dbRes.headers.get('X-Frame-Options')).toBe('DENY');
		expect(await dbRes.json()).toEqual({ count: 256 });
		expect(batchCalls).toBe(1);
		expect(selectCalls).toBe(2);
	});

	it('POST /api/visitor-counter rejects bots and cross-origin requests before querying D1', async () => {
		const { POST } = await import('../pages/api/visitor-counter');

		const botReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'curl/8.5.0',
				origin: 'https://brob.uk',
			},
		});
		const botRes = await POST({ request: botReq, locals: {} } as any);
		expect(botRes.status).toBe(200);
		expect(await botRes.json()).toEqual({ status: 'ignored', reason: 'automated_agent' });

		const xOriginReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 Chrome/130.0',
				origin: 'https://evil.example',
			},
		});
		const xOriginRes = await POST({ request: xOriginReq, locals: {} } as any);
		expect(xOriginRes.status).toBe(403);
		expect(await xOriginRes.json()).toEqual({ status: 'ignored', reason: 'cross_origin' });

		const xSchemeReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 Chrome/130.0',
				origin: 'http://brob.uk',
			},
		});
		const xSchemeRes = await POST({ request: xSchemeReq, locals: {} } as any);
		expect(xSchemeRes.status).toBe(403);
		expect(await xSchemeRes.json()).toEqual({ status: 'ignored', reason: 'cross_origin' });

		const noOriginProdReq = new Request('https://brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 Chrome/130.0',
				'sec-fetch-site': 'cross-site',
			},
		});
		const noOriginRes = await POST({ request: noOriginProdReq, locals: {} } as any);
		expect(noOriginRes.status).toBe(403);
		expect(await noOriginRes.json()).toEqual({ status: 'ignored', reason: 'missing_origin' });
	});

	it('POST /api/visitor-counter keeps preview hosts read-only and deduplicates production visits with waitUntil purge', async () => {
		const previewDb = createMockD1({
			onFirst: () => ({ count: 144 }),
		});
		mockEnv.DB = previewDb;
		const { POST } = await import('../pages/api/visitor-counter');

		const previewReq = new Request('https://preview.brob.uk/api/visitor-counter', {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 Chrome/130.0',
				origin: 'https://preview.brob.uk',
			},
		});
		const previewRes = await POST({ request: previewReq, locals: {} } as any);
		expect(previewRes.status).toBe(200);
		expect(await previewRes.json()).toEqual({ count: 144, mode: 'preview' });

		vi.resetModules();
		const seenHashes = new Set<string>();
		let count = 144;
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
							count++;
							return { success: true, meta: { changes: 1 } };
						}
						return { success: true, meta: { changes: 0 } };
					}
					if (s.sql.startsWith('SELECT count FROM site_counter')) {
						return { success: true, results: [{ count }] };
					}
					return { success: true };
				});
			},
			onRun(sql) {
				if (sql.startsWith('DELETE FROM daily_visitors')) {
					purgeSqlCount++;
					return { meta: { changes: 0 } };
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

		const firstVisit = await prodMod.POST({
			request: makeProdReq(),
			locals: { cfContext: { waitUntil } },
		} as any);
		expect(await firstVisit.json()).toEqual({ count: 145 });
		expect(batchCallCount).toBe(1);
		expect(waitUntil).toHaveBeenCalledTimes(1);
		await Promise.all(waitUntil.mock.calls.map((c) => c[0]));
		expect(purgeSqlCount).toBe(1);

		const repeatVisit = await prodMod.POST({
			request: makeProdReq(),
			locals: { cfContext: { waitUntil } },
		} as any);
		expect(await repeatVisit.json()).toEqual({ count: 145 });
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
		const res = await POST({ request: req, locals: {} } as any);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ count: 312 });
		expect(runSpy).not.toHaveBeenCalled();
	});
});
