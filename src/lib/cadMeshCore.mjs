/**
 * Shared CAD mesh normalization & JSON serialization core.
 * Used by both the browser upload converter (`src/lib/cadConverter.ts`)
 * and the repo CLI converter (`scripts/convert-cad.mjs`).
 */

export const SUPPORTED_CAD_EXTENSIONS = [
	'.stp',
	'.step',
	'.igs',
	'.iges',
	'.stl',
	'.obj',
	'.3mf',
	'.glb',
	'.gltf',
];

export const OCCT_TESSELLATION_PARAMS = {
	linearUnit: 'millimeter',
	linearDeflectionType: 'bounding_box_ratio',
	linearDeflection: 0.002,
	angularDeflection: 0.25,
};

/**
 * Converts an `occt-import-js` result into normalized mesh input blocks,
 * preserving authentic CAD NURBS surface normals.
 */
export function occtResultToMeshInputs(occtResult) {
	if (!occtResult || !occtResult.success || !Array.isArray(occtResult.meshes)) {
		throw new Error('Failed to tessellate CAD B-rep geometry.');
	}
	const inputs = [];
	for (const mesh of occtResult.meshes) {
		const pos = mesh?.attributes?.position?.array;
		if (!pos || pos.length < 9) continue;
		const norm = mesh?.attributes?.normal?.array || null;
		const idx = mesh?.index?.array || null;
		inputs.push({ positions: pos, normals: norm, indices: idx });
	}
	if (!inputs.length) {
		throw new Error('No solid or surface geometry found in CAD file.');
	}
	return inputs;
}

/**
 * Computes per-vertex flat face normals for indexed or non-indexed triangle buffers
 * when source geometry lacks authentic normals (e.g. raw ASCII/binary STL).
 */
function ensureNormals(positions, normals, indices) {
	if (normals && normals.length === positions.length) {
		return normals;
	}
	const out = new Float32Array(positions.length);
	const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(positions.length / 9);
	for (let t = 0; t < triCount; t++) {
		const i0 = (indices ? indices[t * 3] : t * 3) * 3;
		const i1 = (indices ? indices[t * 3 + 1] : t * 3 + 1) * 3;
		const i2 = (indices ? indices[t * 3 + 2] : t * 3 + 2) * 3;
		if (i0 + 2 >= positions.length || i1 + 2 >= positions.length || i2 + 2 >= positions.length) continue;

		const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
		const ux = positions[i1] - ax, uy = positions[i1 + 1] - ay, uz = positions[i1 + 2] - az;
		const vx = positions[i2] - ax, vy = positions[i2 + 1] - ay, vz = positions[i2 + 2] - az;

		let nx = uy * vz - uz * vy;
		let ny = uz * vx - ux * vz;
		let nz = ux * vy - uy * vx;
		const len = Math.hypot(nx, ny, nz) || 1;
		nx /= len;
		ny /= len;
		nz /= len;

		out[i0] += nx; out[i0 + 1] += ny; out[i0 + 2] += nz;
		out[i1] += nx; out[i1 + 1] += ny; out[i1 + 2] += nz;
		out[i2] += nx; out[i2 + 1] += ny; out[i2 + 2] += nz;
	}
	for (let i = 0; i < out.length; i += 3) {
		const len = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
		out[i] /= len;
		out[i + 1] /= len;
		out[i + 2] /= len;
	}
	return out;
}

function round4(n) {
	return Math.round(n * 10000) / 10000;
}

const BCAD_MAGIC = 0x44414342; // 'BCAD' in little-endian
const BCAD_VERSION = 1;
const BCAD_HEADER_BYTES = 32;

/**
 * Computes solid mesh volume (cm³) via signed tetrahedron integration and
 * estimates extruded PETG volume (cm³) assuming 6 walls + 20% crosshatch infill.
 */
export function computeMeshVolumeMetrics(positions, indices, scaleToMm, fallbackBboxCm3 = 1) {
	if (!positions || !positions.length || !indices || !indices.length || !Number.isFinite(scaleToMm) || scaleToMm <= 0) {
		return { meshVolCm3: 0, plasticVolCm3: fallbackBboxCm3 * 0.25 };
	}
	let signedVol = 0;
	let surfArea = 0;
	for (let i = 0; i + 2 < indices.length; i += 3) {
		const a = indices[i] * 3;
		const b = indices[i + 1] * 3;
		const c = indices[i + 2] * 3;
		if (a + 2 >= positions.length || b + 2 >= positions.length || c + 2 >= positions.length) continue;
		const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
		const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
		const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];

		signedVol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;

		const ux = bx - ax, uy = by - ay, uz = bz - az;
		const vx = cx - ax, vy = cy - ay, vz = cz - az;
		const nx = uy * vz - uz * vy;
		const ny = uz * vx - ux * vz;
		const nz = ux * vy - uy * vx;
		surfArea += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
	}

	const meshVolCm3 = (Math.abs(signedVol) * Math.pow(scaleToMm, 3)) / 1000;
	const meshAreaCm2 = (surfArea * Math.pow(scaleToMm, 2)) / 100;
	if (meshVolCm3 <= 0.01) {
		return { meshVolCm3: 0, plasticVolCm3: fallbackBboxCm3 * 0.25 };
	}

	// 6 walls (~2.52mm @ 0.42mm line width) & top/bottom layers (~1.2mm) -> ~2.1mm avg shell
	const avgShellCm = 0.21;
	const shellVolCm3 = meshVolCm3 * (1 - Math.exp(-(meshAreaCm2 * avgShellCm) / meshVolCm3));
	const infillVolCm3 = 0.20 * (meshVolCm3 - shellVolCm3);
	return {
		meshVolCm3,
		plasticVolCm3: Math.max(0.5, shellVolCm3 + infillVolCm3),
	};
}

/**
 * Normalizes one or more meshes into compact typed arrays without boxed JS number overhead.
 */
export function mergeMeshesToTypedCad(meshInputs, meta = {}) {
	if (!meshInputs || !meshInputs.length) {
		throw new Error('No mesh geometry to convert.');
	}

	let totalPosFloats = 0;
	let totalIndices = 0;
	const prepared = [];

	for (const item of meshInputs) {
		const pos = item.positions;
		if (!pos || pos.length < 9) continue;
		const vertCount = Math.floor(pos.length / 3);
		let idx = item.indices;
		if (!idx || !idx.length) {
			idx = new Uint32Array(vertCount);
			for (let i = 0; i < vertCount; i++) idx[i] = i;
		}
		const validIdxLen = Math.floor(idx.length / 3) * 3;
		if (validIdxLen < 3) continue;
		if (validIdxLen !== idx.length) {
			idx = idx.slice ? idx.slice(0, validIdxLen) : Array.prototype.slice.call(idx, 0, validIdxLen);
		}
		const norm = ensureNormals(pos, item.normals, idx);
		prepared.push({ pos, norm, idx, vertCount });
		totalPosFloats += pos.length;
		totalIndices += validIdxLen;
	}

	if (!prepared.length || totalIndices < 3) {
		throw new Error('Mesh contains no valid triangles.');
	}

	let minX = Infinity, maxX = -Infinity;
	let minY = Infinity, maxY = -Infinity;
	let minZ = Infinity, maxZ = -Infinity;

	for (const m of prepared) {
		const p = m.pos;
		for (let i = 0; i < p.length; i += 3) {
			const x = p[i], y = p[i + 1], z = p[i + 2];
			if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
				throw new Error('Mesh contains non-finite vertex coordinates.');
			}
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
			if (z < minZ) minZ = z;
			if (z > maxZ) maxZ = z;
		}
	}

	const spanX = Math.max(maxX - minX, 0.0001);
	const spanY = Math.max(maxY - minY, 0.0001);
	const spanZ = Math.max(maxZ - minZ, 0.0001);
	const maxSpan = Math.max(spanX, spanY, spanZ);
	const scale = 40 / maxSpan;
	const cx = (minX + maxX) / 2;
	const cy = (minY + maxY) / 2;
	const cz = (minZ + maxZ) / 2;

	const vertexCount = totalPosFloats / 3;
	const positions = new Float32Array(totalPosFloats);
	const normals = new Float32Array(totalPosFloats);
	const indices = vertexCount <= 65535 ? new Uint16Array(totalIndices) : new Uint32Array(totalIndices);

	let posOffset = 0;
	let idxOffset = 0;
	let vertOffset = 0;

	for (const m of prepared) {
		const { pos, norm, idx, vertCount } = m;
		for (let i = 0; i < pos.length; i += 3) {
			positions[posOffset + i] = round4((pos[i] - cx) * scale);
			positions[posOffset + i + 1] = round4((pos[i + 1] - cy) * scale);
			positions[posOffset + i + 2] = round4((pos[i + 2] - cz) * scale);

			normals[posOffset + i] = round4(norm[i]);
			normals[posOffset + i + 1] = round4(norm[i + 1]);
			normals[posOffset + i + 2] = round4(norm[i + 2]);
		}
		for (let i = 0; i < idx.length; i++) {
			indices[idxOffset + i] = idx[i] + vertOffset;
		}
		posOffset += pos.length;
		idxOffset += idx.length;
		vertOffset += vertCount;
	}

	const isSubTwoExtent = maxSpan < 2;
	const roundDim = (span) =>
		isSubTwoExtent
			? Math.max(0.001, Math.round(span * 1000) / 1000)
			: Math.max(1, Math.round(span));
	const bbox = {
		width: roundDim(spanX),
		height: roundDim(spanY),
		depth: roundDim(spanZ),
	};
	const maxDimMm = Math.max(bbox.width, bbox.height, bbox.depth, isSubTwoExtent ? 0.001 : 1);
	const fallbackBboxCm3 = Math.max(
		isSubTwoExtent ? 0.001 : 1,
		(bbox.width * bbox.height * bbox.depth) / 1000
	);
	const { meshVolCm3, plasticVolCm3 } = computeMeshVolumeMetrics(
		positions,
		indices,
		maxDimMm / 40,
		fallbackBboxCm3
	);

	const scaleNote = isSubTwoExtent
		? ` (raw extent ${bbox.width} x ${bbox.height} x ${bbox.depth} — check unit scale if authored in meters)`
		: '';
	return {
		id: meta.id || 'uploaded-model',
		name: meta.name || 'Uploaded CAD Model',
		file: meta.file || 'model.stp',
		category: meta.category || 'Uploaded (Session)',
		desc: `${meta.desc || `Client-converted ${meta.file || 'CAD'} mesh (${bbox.width} x ${bbox.height} x ${bbox.depth} mm).`}${scaleNote}`,
		bbox,
		triangles: Math.floor(totalIndices / 3),
		vertices: vertexCount,
		meshVolCm3: Math.round(meshVolCm3 * 100) / 100,
		plasticVolCm3: Math.round(plasticVolCm3 * 100) / 100,
		positions,
		normals,
		indices,
	};
}

/**
 * Encodes a lossless BCAD v1 binary buffer (Float32 positions + Float32 normals + Uint16/Uint32 indices).
 */
export function encodeBcadBinary(model) {
	const positions = model.positions instanceof Float32Array ? model.positions : new Float32Array(model.positions);
	const normals = model.normals instanceof Float32Array ? model.normals : new Float32Array(model.normals);
	const vertexCount = positions.length / 3;
	const indexCount = model.indices.length;
	const useUint32 = vertexCount > 65535;
	const indices = useUint32
		? (model.indices instanceof Uint32Array ? model.indices : new Uint32Array(model.indices))
		: (model.indices instanceof Uint16Array ? model.indices : new Uint16Array(model.indices));

	const totalBytes = BCAD_HEADER_BYTES + positions.byteLength + normals.byteLength + indices.byteLength;
	const buffer = new ArrayBuffer(totalBytes);
	const view = new DataView(buffer);
	view.setUint32(0, BCAD_MAGIC, true);
	view.setUint32(4, BCAD_VERSION, true);
	view.setUint32(8, vertexCount, true);
	view.setUint32(12, indexCount, true);
	view.setUint32(16, useUint32 ? 1 : 0, true);
	view.setFloat32(20, model.bbox?.width ?? 0, true);
	view.setFloat32(24, model.bbox?.height ?? 0, true);
	view.setFloat32(28, model.bbox?.depth ?? 0, true);

	let offset = BCAD_HEADER_BYTES;
	new Float32Array(buffer, offset, positions.length).set(positions);
	offset += positions.byteLength;
	new Float32Array(buffer, offset, normals.length).set(normals);
	offset += normals.byteLength;
	if (useUint32) {
		new Uint32Array(buffer, offset, indices.length).set(indices);
	} else {
		new Uint16Array(buffer, offset, indices.length).set(indices);
	}
	return buffer;
}

/**
 * Decodes a lossless BCAD v1 binary buffer using zero-copy typed-array views.
 */
export function decodeBcadBinary(buffer) {
	if (!buffer || buffer.byteLength < BCAD_HEADER_BYTES) {
		throw new Error('Invalid BCAD buffer: truncated header.');
	}
	const view = new DataView(buffer);
	const magic = view.getUint32(0, true);
	const version = view.getUint32(4, true);
	if (magic !== BCAD_MAGIC || version !== BCAD_VERSION) {
		throw new Error('Invalid BCAD binary header.');
	}
	const vertexCount = view.getUint32(8, true);
	const indexCount = view.getUint32(12, true);
	if (vertexCount === 0 || indexCount === 0 || indexCount % 3 !== 0) {
		throw new Error('Invalid BCAD buffer: invalid vertex or triangle index count.');
	}
	const flags = view.getUint32(16, true);
	const useUint32 = (flags & 1) === 1;
	const roundBboxDim = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0);
	const bbox = {
		width: roundBboxDim(view.getFloat32(20, true)),
		height: roundBboxDim(view.getFloat32(24, true)),
		depth: roundBboxDim(view.getFloat32(28, true)),
	};

	const posBytes = vertexCount * 3 * 4;
	const idxBytes = indexCount * (useUint32 ? 4 : 2);
	const expectedBytes = BCAD_HEADER_BYTES + posBytes * 2 + idxBytes;
	if (!Number.isSafeInteger(expectedBytes) || buffer.byteLength < expectedBytes) {
		throw new Error('Invalid BCAD buffer: truncated geometry payload.');
	}

	let offset = BCAD_HEADER_BYTES;
	const positions = new Float32Array(buffer, offset, vertexCount * 3);
	offset += posBytes;
	const normals = new Float32Array(buffer, offset, vertexCount * 3);
	offset += posBytes;
	const indices = useUint32
		? new Uint32Array(buffer, offset, indexCount)
		: new Uint16Array(buffer, offset, indexCount);

	for (let i = 0; i < indices.length; i++) {
		if (indices[i] >= vertexCount) {
			throw new Error('Invalid BCAD buffer: triangle index out of bounds.');
		}
	}

	return {
		vertices: vertexCount,
		triangles: indexCount / 3,
		bbox,
		positions,
		normals,
		indices,
	};
}

/**
 * Merges one or more triangle meshes, preserves authentic normals,
 * centers at origin, normalizes max span to 40 viewer units, and builds the
 * portfolio CAD JSON payload.
 */
export function mergeMeshesToCadJson(meshInputs, meta = {}) {
	const typed = mergeMeshesToTypedCad(meshInputs, meta);
	return {
		id: typed.id,
		name: typed.name,
		file: typed.file,
		category: typed.category,
		desc: typed.desc,
		bbox: typed.bbox,
		triangles: typed.triangles,
		vertices: typed.vertices,
		positions: Array.from(typed.positions),
		normals: Array.from(typed.normals),
		indices: Array.from(typed.indices),
	};
}
