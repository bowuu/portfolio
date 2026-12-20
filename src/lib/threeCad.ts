// Tree-shakeable Three.js subset for CadModelViewer and cadConverter.
// Avoids dynamic wildcard `import('three')`, letting Vite drop unused Three.js subsystems.
export {
	ACESFilmicToneMapping,
	AmbientLight,
	BufferAttribute,
	BufferGeometry,
	DirectionalLight,
	DoubleSide,
	Float32BufferAttribute,
	FrontSide,
	GridHelper,
	Group,
	MathUtils,
	Matrix3,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	Plane,
	Scene,
	Vector3,
	WebGLRenderer,
} from 'three';
