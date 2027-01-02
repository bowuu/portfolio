import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertCadFileToTyped, formatCadParseError, isSupportedCadFile } from './cadConverter';
import { computeMeshVolumeMetrics, decodeBcadBinary, encodeBcadBinary, mergeMeshesToCadJson, mergeMeshesToTypedCad } from './cadMeshCore.mjs';
import { COLO_NAMES, getVisitorInfoCached, haversineKm } from './colo';
import { COLO_COORDS } from './coloCoords';
import * as threeCad from './threeCad';
import { patchOcctNoEval } from '../../scripts/occtPatch.mjs';
import manifest from '../../public/models/manifest.json';

describe('colo & CAD invariants', () => {
	it('maintains bidirectional 1:1 parity and valid coordinates between COLO_NAMES and COLO_COORDS', () => {
		const nameKeys = Object.keys(COLO_NAMES).sort();
		const coordKeys = Object.keys(COLO_COORDS).sort();
		expect(coordKeys).toEqual(nameKeys);
		for (const code of coordKeys) {
			const [lat, lon] = COLO_COORDS[code];
			expect(Number.isFinite(lat)).toBe(true);
			expect(Number.isFinite(lon)).toBe(true);
			expect(lat).toBeGreaterThanOrEqual(-90);
			expect(lat).toBeLessThanOrEqual(90);
			expect(lon).toBeGreaterThanOrEqual(-180);
			expect(lon).toBeLessThanOrEqual(180);
		}
	});

	it('computes accurate great-circle distance in km', () => {
		expect(haversineKm(40.6413, -73.7781, 40.6413, -73.7781)).toBeCloseTo(0, 6);
		const jfkToLax = haversineKm(40.6413, -73.7781, 33.9416, -118.4085);
		expect(jfkToLax).toBeGreaterThan(3900);
		expect(jfkToLax).toBeLessThan(4020);
	});

	it('validates supported CAD file extensions cleanly', () => {
		for (const valid of ['part.stp', 'PART.STEP', 'bracket.igs', 'mesh.STL', 'case.obj', 'print.3mf', 'scene.glb', 'scene.gltf']) {
			expect(isSupportedCadFile(valid)).toBe(true);
		}
		for (const invalid of ['notes.txt', 'doc.pdf', 'archive.zip', 'noextension']) {
			expect(isSupportedCadFile(invalid)).toBe(false);
		}
	});

	it('normalizes triangle geometry bounds and normals in mergeMeshesToCadJson', () => {
		const result = mergeMeshesToCadJson(
			[
				{
					positions: new Float32Array([0, 0, 0, 20, 0, 0, 0, 10, 0]),
					normals: null,
					indices: null,
				},
			],
			{ id: 'tri', name: 'Triangle', file: 'tri.stl' }
		);
		expect(result.triangles).toBe(1);
		expect(result.vertices).toBe(3);
		expect(result.bbox).toEqual({ width: 20, height: 10, depth: 1 });
		// Span of 20 normalized to 40 -> centered x ranges [-20, 20]
		expect(Math.min(result.positions[0], result.positions[3], result.positions[6])).toBeCloseTo(-20, 3);
		expect(Math.max(result.positions[0], result.positions[3], result.positions[6])).toBeCloseTo(20, 3);
		expect(result.normals).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
	});

	it('round-trips BCAD binary meshes losslessly with exact indices and Float32 attributes', () => {
		const typed = mergeMeshesToTypedCad(
			[
				{
					positions: new Float32Array([0, 0, 0, 20, 0, 0, 0, 10, 0]),
					normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
					indices: new Uint16Array([0, 1, 2]),
				},
			],
			{ id: 'tri', name: 'Triangle', file: 'tri.stl' }
		);
		const bin = encodeBcadBinary(typed);
		const decoded = decodeBcadBinary(bin);
		expect(decoded.vertices).toBe(3);
		expect(decoded.triangles).toBe(1);
		expect(decoded.bbox).toEqual(typed.bbox);
		expect(Array.from(decoded.positions)).toEqual(Array.from(typed.positions));
		expect(Array.from(decoded.normals)).toEqual(Array.from(typed.normals));
		expect(Array.from(decoded.indices)).toEqual([0, 1, 2]);
	});

	it('rejects non-finite vertex coordinates in mergeMeshesToTypedCad', () => {
		expect(() =>
			mergeMeshesToTypedCad([
				{
					positions: new Float32Array([0, 0, 0, Number.NaN, 1, 0, 0, 0, 1]),
					normals: null,
					indices: null,
				},
			])
		).toThrow(/non-finite/i);
		expect(() =>
			mergeMeshesToTypedCad([
				{
					positions: new Float32Array([0, 0, 0, Number.POSITIVE_INFINITY, 1, 0, 0, 0, 1]),
					normals: null,
					indices: null,
				},
			])
		).toThrow(/non-finite/i);
	});

	it('handles non-finite scaleToMm in computeMeshVolumeMetrics and rejects 0-byte CAD uploads', async () => {
		const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
		const indices = new Uint16Array([0, 1, 2]);
		expect(computeMeshVolumeMetrics(positions, indices, Number.NaN, 8)).toEqual({
			meshVolCm3: 0,
			plasticVolCm3: 2,
		});
		expect(computeMeshVolumeMetrics(positions, indices, Number.POSITIVE_INFINITY, 12)).toEqual({
			meshVolCm3: 0,
			plasticVolCm3: 3,
		});
		await expect(convertCadFileToTyped(new File([], 'empty.stl'))).rejects.toThrow(/empty/i);
	});

	it('normalizes malformed CAD parser errors into readable messages while preserving explicit validation errors', async () => {
		expect(formatCadParseError('STL', new RangeError('Offset is outside the bounds of the DataView')).message).toBe(
			'Unable to parse STL file. The file may be malformed, truncated, or corrupted.'
		);
		const explicit = new Error('No mesh geometry found in STL file.');
		expect(formatCadParseError('STL', explicit)).toBe(explicit);
		await expect(convertCadFileToTyped(new File(['not a real stl'], 'broken.stl'))).rejects.toThrow(
			/unable to parse stl file/i
		);
	});

	it('exports every THREE.* symbol referenced by CadModelViewer and cadConverter', () => {
		const files = [
			path.resolve(process.cwd(), 'src/components/CadModelViewer.astro'),
			path.resolve(process.cwd(), 'src/lib/cadConverter.ts'),
		];
		const used = new Set<string>();
		for (const file of files) {
			const src = fs.readFileSync(file, 'utf8');
			for (const match of src.matchAll(/\bTHREE\.(\w+)/g)) {
				used.add(match[1]);
			}
		}
		const missing = [...used].filter((name) => !(name in threeCad));
		expect(missing).toEqual([]);
	});

	it('verifies every manifest entry points to valid lossless .bin and .stp assets on disk', () => {
		const publicDir = path.resolve(process.cwd(), 'public');
		for (const entry of manifest) {
			const binPath = path.join(publicDir, entry.binFile.replace(/^\/+/, ''));
			const stpPath = path.join(publicDir, entry.stepFile.replace(/^\/+/, ''));
			expect(fs.existsSync(binPath)).toBe(true);
			expect(fs.existsSync(stpPath)).toBe(true);
			expect(entry.stepFile).not.toContain('Artwrest');
			const buf = fs.readFileSync(binPath);
			const decoded = decodeBcadBinary(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
			expect(decoded.vertices).toBe(entry.vertices);
			expect(decoded.triangles).toBe(entry.triangles);
			expect(typeof entry.meshVolCm3).toBe('number');
			expect(typeof entry.plasticVolCm3).toBe('number');
		}
	});
	it('surfaces alert fallback overlay on WebGL unavailability and webglcontextlost', () => {
		const cadSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CadModelViewer.astro'), 'utf8');
		expect(cadSrc).toContain('function showCadOverlayError(');
		expect(cadSrc).toContain("loadingOverlay?.setAttribute('role', 'alert')");
		expect(cadSrc).toContain("showCadOverlayError('WebGL is unavailable or blocked in this browser.')");
		expect(cadSrc).toContain("showCadOverlayError('WebGL context was lost. Restoring automatically, or refresh the page.')");
		expect(cadSrc).toContain("canvas!.getContext('webgl2', glAttrs)");
	});
});

describe('getVisitorInfoCached', () => {
	const originalWindow = (globalThis as any).window;
	const originalFetch = globalThis.fetch;

	afterEach(() => {
		vi.useRealTimers();
		if (originalWindow === undefined) delete (globalThis as any).window;
		else (globalThis as any).window = originalWindow;
		globalThis.fetch = originalFetch;
	});

	it('deduplicates concurrent fetches and retries after a transient failure', async () => {
		const mockWin: Record<string, unknown> = {};
		(globalThis as any).window = mockWin;
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({ ok: false })
			.mockResolvedValueOnce({ ok: true, json: async () => ({ coloCode: 'IAD' }) });
		globalThis.fetch = fetchMock as any;

		const [firstA, firstB] = await Promise.all([getVisitorInfoCached(), getVisitorInfoCached()]);
		expect(firstA).toBeNull();
		expect(firstB).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1);

		const second = await getVisitorInfoCached();
		const cached = await getVisitorInfoCached();
		expect(second).toEqual({ coloCode: 'IAD' });
		expect(cached).toEqual({ coloCode: 'IAD' });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('retries after a network throw, abort timeout, or forceRefresh', async () => {
		vi.useFakeTimers();
		const mockWin: Record<string, unknown> = {};
		(globalThis as any).window = mockWin;
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockImplementationOnce(
				(_url: string, init?: RequestInit) =>
					new Promise((_resolve, reject) => {
						init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
					})
			)
			.mockResolvedValueOnce({ ok: true, json: async () => ({ coloCode: 'FRA' }) })
			.mockResolvedValueOnce({ ok: true, json: async () => ({ coloCode: 'AMS' }) });
		globalThis.fetch = fetchMock as any;

		expect(await getVisitorInfoCached()).toBeNull();
		const timeoutReq = getVisitorInfoCached();
		await vi.advanceTimersByTimeAsync(4100);
		expect(await timeoutReq).toBeNull();

		expect(await getVisitorInfoCached()).toEqual({ coloCode: 'FRA' });
		expect(await getVisitorInfoCached({ forceRefresh: true })).toEqual({ coloCode: 'AMS' });
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});
});

describe('occt-import-js CSP zero-eval patch', () => {
	it('removes both embind newFunc(Function) codegen sites and throws on drifted input', () => {
		const raw = fs.readFileSync(
			path.resolve(process.cwd(), 'node_modules/occt-import-js/dist/occt-import-js.js'),
			'utf8'
		);
		expect(raw).toContain('newFunc(Function,');
		const patched = patchOcctNoEval(raw);
		expect(patched).not.toContain('newFunc(Function,');
		expect(patched).toContain('cppInvokerFunc.apply(null,wired)');
		expect(patched).toContain('reflectConstruct(func,argsList)');
		expect(() => patchOcctNoEval('function drifted() {}')).toThrow(/craftInvokerFunction/);
	});
});
