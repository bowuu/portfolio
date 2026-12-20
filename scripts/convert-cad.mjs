#!/usr/bin/env node
/**
 * Rebuilds public/models/*.bin (lossless BCAD v1 binary meshes) from source CAD files
 * (.stp/.step/.igs/.iges) using the exact same mesh normalization & normal-preserving
 * pipeline as the browser CAD upload converter (`src/lib/cadMeshCore.mjs`).
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import occtimportjs from 'occt-import-js';
import {
	encodeBcadBinary,
	mergeMeshesToTypedCad,
	occtResultToMeshInputs,
	OCCT_TESSELLATION_PARAMS,
} from '../src/lib/cadMeshCore.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const manifestPath = path.join(publicDir, 'models', 'manifest.json');

async function main() {
	const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
	const occt = await occtimportjs();

	let converted = 0;
	let totalBytes = 0;
	for (const entry of manifest) {
		const stepRel = (entry.stepFile || `/models/${entry.file}`).replace(/^\/+/, '');
		const stepAbs = path.join(publicDir, stepRel);
		const binRel = (entry.binFile || `/models/${entry.id}.bin`).replace(/^\/+/, '');
		const binAbs = path.join(publicDir, binRel);

		if (!fs.existsSync(stepAbs)) {
			console.warn(`⚠️  Skipping ${entry.id}: missing ${stepRel}`);
			continue;
		}

		const ext = path.extname(stepAbs).toLowerCase();
		const bytes = new Uint8Array(fs.readFileSync(stepAbs));
		const occtResult =
			ext === '.igs' || ext === '.iges'
				? occt.ReadIgesFile(bytes, OCCT_TESSELLATION_PARAMS)
				: occt.ReadStepFile(bytes, OCCT_TESSELLATION_PARAMS);

		const meshInputs = occtResultToMeshInputs(occtResult);
		const payload = mergeMeshesToTypedCad(meshInputs, {
			id: entry.id,
			name: entry.name,
			file: entry.file,
			category: entry.category,
			desc: entry.desc,
		});

		if (entry.rotateXDeg === 180) {
			for (let i = 0; i < payload.positions.length; i += 3) {
				payload.positions[i + 1] = -payload.positions[i + 1];
				payload.positions[i + 2] = -payload.positions[i + 2];
				payload.normals[i + 1] = -payload.normals[i + 1];
				payload.normals[i + 2] = -payload.normals[i + 2];
			}
		}

		const binary = Buffer.from(encodeBcadBinary(payload));
		fs.writeFileSync(binAbs, binary);
		totalBytes += binary.byteLength;

		entry.dimensions = `${payload.bbox.width} x ${payload.bbox.height} x ${payload.bbox.depth} mm`;
		entry.binFile = `/${binRel.replace(/\\/g, '/')}`;
		delete entry.jsonFile;
		entry.triangles = payload.triangles;
		entry.vertices = payload.vertices;
		entry.meshVolCm3 = payload.meshVolCm3;
		entry.plasticVolCm3 = payload.plasticVolCm3;

		converted++;
		console.log(
			`✅ ${entry.id.padEnd(22)} ${entry.dimensions.padEnd(20)} ${String(payload.triangles).padStart(6)} tris  ${String(payload.vertices).padStart(6)} verts  ${(binary.byteLength / 1024).toFixed(1).padStart(6)} KB`
		);
	}

	fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
	console.log(`\nDone! Rebuilt ${converted} lossless BCAD binary models (${(totalBytes / (1024 * 1024)).toFixed(2)} MB total) and synced manifest.json.`);
}

main().catch((err) => {
	console.error('❌ CAD conversion failed:', err);
	process.exit(1);
});
