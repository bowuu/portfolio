import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSupportedCadFile } from './cadConverter';
import { mergeMeshesToCadJson } from './cadMeshCore.mjs';
import { COLO_NAMES, haversineKm } from './colo';
import { COLO_COORDS } from './coloCoords';
import manifest from '../../public/models/manifest.json';

describe('colo & CAD invariants', () => {
	it('provides friendly city names in COLO_NAMES for every PoP in COLO_COORDS', () => {
		const missing = Object.keys(COLO_COORDS).filter((code) => !COLO_NAMES[code]);
		expect(missing).toEqual([]);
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

	it('verifies every manifest entry points to existing .json and .stp assets on disk', () => {
		const publicDir = path.resolve(process.cwd(), 'public');
		for (const entry of manifest) {
			const jsonPath = path.join(publicDir, entry.jsonFile.replace(/^\/+/, ''));
			const stpPath = path.join(publicDir, entry.stepFile.replace(/^\/+/, ''));
			expect(fs.existsSync(jsonPath)).toBe(true);
			expect(fs.existsSync(stpPath)).toBe(true);
			expect(entry.stepFile).not.toContain('Artwrest');
		}
	});
});
