import type * as ThreeTypes from 'three';
import {
	mergeMeshesToTypedCad,
	occtResultToMeshInputs,
	OCCT_TESSELLATION_PARAMS,
	SUPPORTED_CAD_EXTENSIONS,
} from './cadMeshCore.mjs';

export { SUPPORTED_CAD_EXTENSIONS };

export const MAX_CAD_UPLOAD_BYTES = 50 * 1024 * 1024;

export interface CadTypedModel {
	id: string;
	name: string;
	file: string;
	category: string;
	desc: string;
	bbox: { width: number; height: number; depth: number };
	triangles: number;
	vertices: number;
	meshVolCm3: number;
	plasticVolCm3: number;
	positions: Float32Array;
	normals: Float32Array;
	indices: Uint16Array | Uint32Array;
}

export interface CadJsonModel {
	id: string;
	name: string;
	file: string;
	category: string;
	desc: string;
	bbox: { width: number; height: number; depth: number };
	triangles: number;
	vertices: number;
	positions: number[];
	normals: number[];
	indices: number[];
}

export function cadTypedToJson(model: CadTypedModel): CadJsonModel {
	return {
		id: model.id,
		name: model.name,
		file: model.file,
		category: model.category,
		desc: model.desc,
		bbox: model.bbox,
		triangles: model.triangles,
		vertices: model.vertices,
		positions: Array.from(model.positions),
		normals: Array.from(model.normals),
		indices: Array.from(model.indices),
	};
}

let occtInstancePromise: Promise<any> | null = null;

async function getOcctInstance() {
	if (!occtInstancePromise) {
		occtInstancePromise = (async () => {
			const [{ default: occtimportjs }, { default: wasmUrl }] = await Promise.all([
				import('occt-import-js'),
				import('occt-import-js/dist/occt-import-js.wasm?url'),
			]);
			return occtimportjs({
				locateFile: (file: string) => (file.endsWith('.wasm') ? wasmUrl : file),
			});
		})().catch((err) => {
			occtInstancePromise = null;
			throw err;
		});
	}
	return occtInstancePromise;
}

function collectThreeObjectMeshes(root: ThreeTypes.Object3D) {
	const inputs: Array<{ positions: Float32Array; normals: Float32Array | null; indices: ArrayLike<number> | null }> = [];
	root.updateMatrixWorld(true);

	root.traverse((obj: any) => {
		if (!obj.isMesh || !obj.geometry) return;
		const geom: ThreeTypes.BufferGeometry = obj.geometry;
		const posAttr = geom.getAttribute('position');
		if (!posAttr) return;

		const cloned = geom.clone();
		cloned.applyMatrix4(obj.matrixWorld);
		const pos = cloned.getAttribute('position');
		const norm = cloned.getAttribute('normal');
		// Note: BufferGeometry.applyMatrix4() already transforms normals via the normal matrix.

		const idxAttr = cloned.getIndex();
		inputs.push({
			positions: new Float32Array(pos.array as ArrayLike<number>),
			normals: norm ? new Float32Array(norm.array as ArrayLike<number>) : null,
			indices: idxAttr ? idxAttr.array : null,
		});
		cloned.dispose();
	});

	if (!inputs.length) {
		throw new Error('No mesh geometry found in file.');
	}
	return inputs;
}

const MATERIAL_TEXTURE_PROPS = [
	'map',
	'normalMap',
	'roughnessMap',
	'metalnessMap',
	'emissiveMap',
	'aoMap',
	'bumpMap',
] as const;

function disposeMaterial(mat: any) {
	if (!mat) return;
	for (const prop of MATERIAL_TEXTURE_PROPS) {
		const tex = mat[prop];
		if (tex && typeof tex.dispose === 'function') {
			tex.dispose();
		}
	}
	if (typeof mat.dispose === 'function') {
		mat.dispose();
	}
}

function disposeThreeObject(root: ThreeTypes.Object3D | null | undefined) {
	if (!root) return;
	root.traverse((obj: any) => {
		if (obj.geometry && typeof obj.geometry.dispose === 'function') {
			obj.geometry.dispose();
		}
		if (Array.isArray(obj.material)) {
			obj.material.forEach(disposeMaterial);
		} else if (obj.material) {
			disposeMaterial(obj.material);
		}
	});
}

export function getFileExtension(filename: string): string {
	const dot = filename.lastIndexOf('.');
	return dot >= 0 ? filename.slice(dot).toLowerCase() : '';
}

export function isSupportedCadFile(filename: string): boolean {
	return SUPPORTED_CAD_EXTENSIONS.includes(getFileExtension(filename));
}

export function formatCadParseError(formatLabel: string, err: unknown): Error {
	const raw = err instanceof Error ? err.message : String(err ?? '');
	if (
		/no mesh geometry|contains no scene|unsupported file format|empty \(0 bytes\)|exceeds the/i.test(raw)
	) {
		return err instanceof Error ? err : new Error(raw);
	}
	return new Error(`Unable to parse ${formatLabel} file. The file may be malformed, truncated, or corrupted.`);
}

/**
 * Converts a user-uploaded CAD file (STEP, IGES, STL, OBJ, 3MF, GLB/GLTF)
 * into compact typed arrays entirely client-side without boxed JS number overhead.
 */
export async function convertCadFileToTyped(file: File): Promise<CadTypedModel> {
	if (!isSupportedCadFile(file.name)) {
		const ext = getFileExtension(file.name);
		throw new Error(`Unsupported file format "${ext || 'unknown'}". Supported: ${SUPPORTED_CAD_EXTENSIONS.join(', ')}`);
	}
	if (file.size === 0) {
		throw new Error('File is empty (0 bytes).');
	}
	if (file.size > MAX_CAD_UPLOAD_BYTES) {
		throw new Error(`File exceeds the ${Math.round(MAX_CAD_UPLOAD_BYTES / (1024 * 1024))} MB client-side conversion limit.`);
	}
	const ext = getFileExtension(file.name);

	const buffer = await file.arrayBuffer();
	const baseName = file.name.replace(/\.[^.]+$/, '');
	const id = `upload-${baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
	const meta = {
		id,
		name: baseName,
		file: file.name,
		category: 'Uploaded (Session)',
		desc: `Local ${ext.slice(1).toUpperCase()} upload (${file.name}) converted in-browser.`,
	};

	if (ext === '.stp' || ext === '.step' || ext === '.igs' || ext === '.iges') {
		const label = ext === '.igs' || ext === '.iges' ? 'IGES' : 'STEP';
		const occt = await getOcctInstance();
		const bytes = new Uint8Array(buffer);
		try {
			const result =
				label === 'IGES'
					? occt.ReadIgesFile(bytes, OCCT_TESSELLATION_PARAMS)
					: occt.ReadStepFile(bytes, OCCT_TESSELLATION_PARAMS);
			const meshInputs = occtResultToMeshInputs(result);
			return mergeMeshesToTypedCad(meshInputs, meta) as CadTypedModel;
		} catch (err) {
			throw formatCadParseError(label, err);
		}
	}

	await import('./threeCad');

	if (ext === '.stl') {
		const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
		let geom: ThreeTypes.BufferGeometry | null = null;
		try {
			geom = new STLLoader().parse(buffer);
			const pos = geom.getAttribute('position');
			if (!pos || pos.count < 3) {
				throw new Error('No mesh geometry found in STL file.');
			}
			const norm = geom.getAttribute('normal');
			const idx = geom.getIndex();
			const inputs = [
				{
					positions: new Float32Array(pos.array as ArrayLike<number>),
					normals: norm ? new Float32Array(norm.array as ArrayLike<number>) : null,
					indices: idx ? idx.array : null,
				},
			];
			return mergeMeshesToTypedCad(inputs, meta) as CadTypedModel;
		} catch (err) {
			throw formatCadParseError('STL', err);
		} finally {
			geom?.dispose();
		}
	}

	if (ext === '.obj') {
		const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
		let group: ThreeTypes.Group | null = null;
		try {
			const text = new TextDecoder().decode(buffer);
			group = new OBJLoader().parse(text);
			return mergeMeshesToTypedCad(collectThreeObjectMeshes(group), meta) as CadTypedModel;
		} catch (err) {
			throw formatCadParseError('OBJ', err);
		} finally {
			disposeThreeObject(group);
		}
	}

	if (ext === '.3mf') {
		const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js');
		let group: ThreeTypes.Group | null = null;
		try {
			group = new ThreeMFLoader().parse(buffer);
			return mergeMeshesToTypedCad(collectThreeObjectMeshes(group), meta) as CadTypedModel;
		} catch (err) {
			throw formatCadParseError('3MF', err);
		} finally {
			disposeThreeObject(group);
		}
	}

	if (ext === '.glb' || ext === '.gltf') {
		const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
		let gltf: any = null;
		try {
			gltf = await new Promise<any>((resolve, reject) => {
				new GLTFLoader().parse(buffer, '', resolve, reject);
			});
			if (!gltf?.scene) {
				throw new Error('GLTF/GLB file contains no scene.');
			}
			return mergeMeshesToTypedCad(collectThreeObjectMeshes(gltf.scene), meta) as CadTypedModel;
		} catch (err) {
			throw formatCadParseError(ext === '.glb' ? 'GLB' : 'GLTF', err);
		} finally {
			disposeThreeObject(gltf?.scene);
		}
	}

	throw new Error(`Unsupported file format "${ext}".`);
}

/**
 * Converts a user-uploaded CAD file (STEP, IGES, STL, OBJ, 3MF, GLB/GLTF)
 * into the viewer's high-quality JSON mesh format entirely client-side.
 */
export async function convertCadFileToJson(file: File): Promise<CadJsonModel> {
	return cadTypedToJson(await convertCadFileToTyped(file));
}
