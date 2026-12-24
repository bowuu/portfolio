// Tree-shakeable Three.js subset for CadModelViewer and cadConverter.
// Avoids dynamic wildcard `import('three')`, letting Vite drop unused Three.js subsystems.
export {
	ACESFilmicToneMapping,
	AmbientLight,
	BufferAttribute,
	BufferGeometry,
	DirectionalLight,
	DoubleSide,
	FrontSide,
	GridHelper,
	Group,
	MathUtils,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	Plane,
	Scene,
	Vector3,
	WebGLRenderer,
} from 'three';
