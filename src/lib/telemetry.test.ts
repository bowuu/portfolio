import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const getVisitorInfoCachedMock = vi.fn();

vi.mock('./colo', async () => {
	const actual = await vi.importActual<typeof import('./colo')>('./colo');
	return {
		...actual,
		getVisitorInfoCached: getVisitorInfoCachedMock,
	};
});

class FakeWebGLRenderingContext {
	private renderer: unknown;
	private hasDebugExt: boolean;
	private throwOnParam: boolean;
	loseContext = vi.fn();

	constructor(renderer: unknown, hasDebugExt = true, throwOnParam = false) {
		this.renderer = renderer;
		this.hasDebugExt = hasDebugExt;
		this.throwOnParam = throwOnParam;
	}
	getExtension(name: string) {
		if (name === 'WEBGL_debug_renderer_info') {
			return this.hasDebugExt ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : null;
		}
		if (name === 'WEBGL_lose_context') {
			return { loseContext: this.loseContext };
		}
		return null;
	}
	getParameter(_pname: number) {
		if (this.throwOnParam) throw new Error('blocked');
		return this.renderer;
	}
}

describe('telemetry detectGPU & encoder helpers', () => {
	const origDoc = (globalThis as any).document;
	const origWebGL = (globalThis as any).WebGLRenderingContext;

	afterEach(() => {
		if (origDoc === undefined) delete (globalThis as any).document;
		else (globalThis as any).document = origDoc;
		if (origWebGL === undefined) delete (globalThis as any).WebGLRenderingContext;
		else (globalThis as any).WebGLRenderingContext = origWebGL;
		vi.restoreAllMocks();
	});

	it('normalizes ANGLE, Metal, Adreno, Mesa, and Apple GPU strings and always releases WebGL context', async () => {
		(globalThis as any).WebGLRenderingContext = FakeWebGLRenderingContext;
		const cases: Array<[string, string]> = [
			['ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'NVIDIA GeForce RTX 4090'],
			['ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max GPU, Unspecified Version)', 'Apple M3 Max'],
			['Apple GPU', 'Apple GPU'],
			['Adreno (TM) 750 (0x1234abcd)', 'Qualcomm Adreno 750'],
			['Mesa DRI Intel(R) Iris(R) Xe Graphics, or similar.', 'Intel Iris Xe Graphics'],
		];

		const { detectGPU } = await import('./telemetry');
		for (const [raw, expected] of cases) {
			const ctx = new FakeWebGLRenderingContext(raw);
			const canvas = {
				width: 300,
				height: 150,
				getContext: vi.fn(() => ctx),
			};
			(globalThis as any).document = { createElement: vi.fn(() => canvas) };

			expect(detectGPU()).toBe(expected);
			expect(ctx.loseContext).toHaveBeenCalledTimes(1);
			expect(canvas.width).toBe(0);
			expect(canvas.height).toBe(0);
		}
	});

	it('returns accurate fallbacks when WebGL is missing, debug info is blocked, renderer is null, or getParameter throws', async () => {
		(globalThis as any).WebGLRenderingContext = FakeWebGLRenderingContext;
		const { detectGPU } = await import('./telemetry');

		(globalThis as any).document = { createElement: vi.fn(() => ({ width: 10, height: 10, getContext: () => null })) };
		expect(detectGPU()).toBe('Hardware Accelerated (WebGL unavailable)');

		const noExt = new FakeWebGLRenderingContext('NVIDIA', false);
		(globalThis as any).document = { createElement: vi.fn(() => ({ width: 10, height: 10, getContext: () => noExt })) };
		expect(detectGPU()).toBe('Hardware Accelerated GPU');
		expect(noExt.loseContext).toHaveBeenCalledTimes(1);

		const nullRenderer = new FakeWebGLRenderingContext(null, true);
		(globalThis as any).document = { createElement: vi.fn(() => ({ width: 10, height: 10, getContext: () => nullRenderer })) };
		expect(detectGPU()).toBe('Hardware Accelerated GPU');

		const throwing = new FakeWebGLRenderingContext('x', true, true);
		const throwCanvas = { width: 10, height: 10, getContext: () => throwing };
		(globalThis as any).document = { createElement: vi.fn(() => throwCanvas) };
		expect(detectGPU()).toBe('Generic Graphics Accelerator');
		expect(throwing.loseContext).toHaveBeenCalledTimes(1);
		expect(throwCanvas.width).toBe(0);
		expect(throwCanvas.height).toBe(0);
	});

	it('handles default avc profile fallback list, casing, unknown codecs, and empty probe configs', async () => {
		const { buildWebrtcEncoderContentTypes, probeMcEncoderPower, triggerHeavyTelemetryProbes } = await import('./telemetry');
		const avcFallback = buildWebrtcEncoderContentTypes('avc');
		expect(avcFallback).toHaveLength(6);
		expect(avcFallback[avcFallback.length - 1]).toBe('video/H264');

		expect(buildWebrtcEncoderContentTypes('avc', 'avc1.64002A')).toEqual([
			'video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=64002a',
			'video/H264; profile-level-id=64002a',
			'video/H264',
		]);
		expect(buildWebrtcEncoderContentTypes('avc', 'not-a-profile')).toEqual(avcFallback);
		expect(buildWebrtcEncoderContentTypes('mpeg2')).toEqual([]);

		const encodingInfo = vi
			.fn()
			.mockRejectedValueOnce(new Error('bad profile'))
			.mockResolvedValueOnce({ supported: true, powerEfficient: true });
		const webrtcCfgs = [
			{ type: 'webrtc' as const, video: { contentType: 'video/H264; profile-level-id=bad', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 24 } },
			{ type: 'webrtc' as const, video: { contentType: 'video/H264', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 24 } },
		];
		await expect(probeMcEncoderPower({ encodingInfo }, webrtcCfgs, [])).resolves.toBe(true);
		await expect(probeMcEncoderPower({ encodingInfo: vi.fn() }, [], [])).resolves.toBeNull();
		await expect(
			probeMcEncoderPower(
				{ encodingInfo: vi.fn().mockResolvedValue({ supported: true }) },
				[],
				[{ type: 'record', video: { contentType: 'video/mp4', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 24 } }]
			)
		).resolves.toBeNull();

		await expect(triggerHeavyTelemetryProbes()).resolves.toBeUndefined();
	});
});

describe('telemetry visitor-info retry & reset state', () => {
	const origDoc = (globalThis as any).document;
	const origWin = (globalThis as any).window;
	const origMO = (globalThis as any).MutationObserver;
	const origIO = (globalThis as any).IntersectionObserver;
	const origScreen = (globalThis as any).screen;
	const origFetch = globalThis.fetch;

	afterEach(() => {
		getVisitorInfoCachedMock.mockReset();
		if (origDoc === undefined) delete (globalThis as any).document;
		else (globalThis as any).document = origDoc;
		if (origWin === undefined) delete (globalThis as any).window;
		else (globalThis as any).window = origWin;
		if (origMO === undefined) delete (globalThis as any).MutationObserver;
		else (globalThis as any).MutationObserver = origMO;
		if (origIO === undefined) delete (globalThis as any).IntersectionObserver;
		else (globalThis as any).IntersectionObserver = origIO;
		if (origScreen === undefined) delete (globalThis as any).screen;
		else (globalThis as any).screen = origScreen;
		globalThis.fetch = origFetch;
		vi.restoreAllMocks();
	});

	it('reveals Retry on /api/visitor-info failure, disables while retrying, and hides on success', async () => {
		vi.resetModules();

		class FakeClasses {
			private s = new Set<string>();
			constructor(initial: string[] = []) {
				initial.forEach((n) => this.s.add(n));
			}
			add(...n: string[]) {
				n.forEach((x) => this.s.add(x));
			}
			remove(...n: string[]) {
				n.forEach((x) => this.s.delete(x));
			}
			contains(n: string) {
				return this.s.has(n);
			}
			toggle(n: string, force?: boolean) {
				if (force === undefined) {
					if (this.s.has(n)) {
						this.s.delete(n);
						return false;
					}
					this.s.add(n);
					return true;
				}
				if (force) this.s.add(n);
				else this.s.delete(n);
				return force;
			}
		}

		const makeEl = (initialClasses: string[] = []) => {
			const listeners = new Map<string, Array<(e: any) => void>>();
			return {
				dataset: {} as Record<string, string>,
				textContent: '',
				innerHTML: '',
				title: '',
				disabled: false,
				onclick: null as any,
				classList: new FakeClasses(initialClasses),
				setAttribute() {},
				removeAttribute() {},
				getAttribute() {
					return null;
				},
				addEventListener(type: string, fn: (e: any) => void) {
					const list = listeners.get(type) ?? [];
					list.push(fn);
					listeners.set(type, list);
				},
				click() {
					const ev = { stopPropagation() {} };
					for (const fn of listeners.get('click') ?? []) fn(ev);
				},
			};
		};

		const els: Record<string, ReturnType<typeof makeEl>> = {
			debug: makeEl(),
			't-ipv4': makeEl(),
			't-ipv6': makeEl(),
			't-location': makeEl(),
			't-edge': makeEl(),
			't-isp': makeEl(),
			'retry-visitor-info-btn': makeEl(['hidden']),
			'open-map-btn': makeEl(),
			'open-edge-map-btn': makeEl(),
		};

		(globalThis as any).MutationObserver = class {
			observe() {}
			disconnect() {}
		};
		delete (globalThis as any).IntersectionObserver;
		(globalThis as any).document = {
			documentElement: { getAttribute: () => 'dark' },
			head: { appendChild: vi.fn() },
			createElement: () => ({}),
			getElementById: (id: string) => els[id] ?? null,
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener() {},
		};
		const fakeScreen = { width: 1920, height: 1080, colorDepth: 24, orientation: { type: 'landscape-primary', addEventListener() {} } };
		(globalThis as any).screen = fakeScreen;
		(globalThis as any).window = {
			location: { hash: '' },
			screen: fakeScreen,
			devicePixelRatio: 1,
			innerWidth: 1920,
			innerHeight: 1080,
			matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
			requestAnimationFrame: () => 1,
			cancelAnimationFrame() {},
			setTimeout: globalThis.setTimeout.bind(globalThis),
			clearTimeout: globalThis.clearTimeout.bind(globalThis),
			addEventListener() {},
		};
		globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline')) as any;

		getVisitorInfoCachedMock
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({
				ip: '203.0.113.10',
				city: 'Ashburn',
				region: 'VA',
				country: 'US',
				coloCode: 'IAD',
				asn: 13335,
				isp: 'Cloudflare',
				latitude: 39.04,
				longitude: -77.49,
			});

		const { initTelemetry, triggerHeavyTelemetryProbes } = await import('./telemetry');
		initTelemetry();
		await triggerHeavyTelemetryProbes();

		expect(els['t-ipv4'].textContent).toBe('Unavailable');
		expect(els['t-edge'].textContent).toBe('Edge unreachable');
		expect(els['t-location'].textContent).toBe('Unavailable');
		expect(els['t-isp'].textContent).toBe('Unavailable');
		expect(els['retry-visitor-info-btn'].classList.contains('hidden')).toBe(false);
		expect(els['retry-visitor-info-btn'].disabled).toBe(false);

		// Clicking Retry disables button, shows Retrying..., and succeeds on next response
		els['retry-visitor-info-btn'].click();
		expect(els['retry-visitor-info-btn'].disabled).toBe(true);
		expect(els['t-edge'].textContent).toBe('Retrying...');

		await triggerHeavyTelemetryProbes();
		expect(getVisitorInfoCachedMock).toHaveBeenCalledTimes(2);
		expect(els['t-ipv4'].textContent).toBe('203.0.113.10');
		expect(els['t-location'].textContent).toBe('Ashburn, VA, US');
		expect(els['t-edge'].textContent).toContain('IAD');
		expect(els['t-isp'].textContent).toBe('Cloudflare (AS13335)');
		expect(els['retry-visitor-info-btn'].classList.contains('hidden')).toBe(true);
		expect(els['retry-visitor-info-btn'].disabled).toBe(false);
	});

	it('keeps format helpers and static-vs-visitor retry separation intact in telemetry.ts', () => {
		const src = fs.readFileSync(path.join(process.cwd(), 'src/lib/telemetry.ts'), 'utf8');
		expect(src).toContain('if (!staticProbesDone)');
		expect(src).toContain('if (!visitorProbeOk)');
		expect(src).toContain('heavyProbesPromise = null;');
		expect(src).toContain('function formatByteSize(');
		expect(src).toContain('function formatArch(');
		expect(src).toContain('function formatCompactIpv6(');
	});
});
