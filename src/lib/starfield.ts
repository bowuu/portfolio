export type StarTier = 'pinpoint' | 'medium' | 'hero';

export interface Star {
	/** Horizontal position in CSS pixels. */
	x: number;
	/** Vertical position in CSS pixels. */
	y: number;
	/** Horizontal velocity in CSS pixels per second (always non-zero). */
	vx: number;
	/** Vertical velocity in CSS pixels per second (always non-zero). */
	vy: number;
	/** Visual size in CSS pixels (width for pinpoint square, radius for circle). */
	size: number;
	/** Constant grayscale fill color (e.g. '#ffffff'). */
	color: string;
	tier: StarTier;
}

export interface StarfieldState {
	width: number;
	height: number;
	stars: Star[];
}

/** Drift angle (~16 deg) so every star crosses both horizontal and vertical zone grids. */
export const STARFIELD_DRIFT_ANGLE_RAD = 0.28;

const AREA_PER_STAR = 19000;
const MIN_STARS = 50;
const MAX_STARS = 180;
const HERO_MIN_SEPARATION_FRAC = 0.14;
const HERO_SPAWN_ATTEMPTS = 10;

const COS_DRIFT = Math.cos(STARFIELD_DRIFT_ANGLE_RAD);
const SIN_DRIFT = Math.sin(STARFIELD_DRIFT_ANGLE_RAD);

/** Compute a sparse, resolution-scaled star count so FALD zones stay isolated. */
export function computeStarCount(width: number, height: number): number {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return MIN_STARS;
	}
	const raw = Math.round((width * height) / AREA_PER_STAR);
	return Math.max(MIN_STARS, Math.min(MAX_STARS, raw));
}

function grayHex(level: number): string {
	const v = Math.max(0, Math.min(255, Math.round(level)));
	const h = v.toString(16).padStart(2, '0');
	return `#${h}${h}${h}`;
}

function makeStar(
	width: number,
	height: number,
	tier: StarTier,
	existingHeroes: Star[],
	rng: () => number
): Star {
	let speed: number;
	let size: number;
	let color: string;

	if (tier === 'pinpoint') {
		speed = 18 + rng() * 14;
		size = rng() < 0.65 ? 1 : 1.5;
		color = rng() < 0.45 ? '#ffffff' : grayHex(112 + rng() * 88);
	} else if (tier === 'medium') {
		speed = 42 + rng() * 26;
		size = 1.4 + rng() * 0.8;
		color = rng() < 0.6 ? '#ffffff' : grayHex(212 + rng() * 38);
	} else {
		speed = 80 + rng() * 45;
		size = 2.6 + rng() * 1.4;
		color = '#ffffff';
	}

	let x = rng() * width;
	let y = rng() * height;

	if (tier === 'hero' && existingHeroes.length > 0) {
		const minSep = Math.min(width, height) * HERO_MIN_SEPARATION_FRAC;
		const minSepSq = minSep * minSep;
		let bestX = x;
		let bestY = y;
		let bestDistSq = -1;

		for (let attempt = 0; attempt < HERO_SPAWN_ATTEMPTS; attempt++) {
			const cx = attempt === 0 ? x : rng() * width;
			const cy = attempt === 0 ? y : rng() * height;
			let nearestSq = Infinity;
			for (const other of existingHeroes) {
				const dx = cx - other.x;
				const dy = cy - other.y;
				const dSq = dx * dx + dy * dy;
				if (dSq < nearestSq) nearestSq = dSq;
			}
			if (nearestSq >= minSepSq) {
				bestX = cx;
				bestY = cy;
				break;
			}
			if (nearestSq > bestDistSq) {
				bestDistSq = nearestSq;
				bestX = cx;
				bestY = cy;
			}
		}
		x = bestX;
		y = bestY;
	}

	return {
		x,
		y,
		vx: speed * COS_DRIFT,
		vy: speed * SIN_DRIFT,
		size,
		color,
		tier
	};
}

function pickTier(index: number, count: number): StarTier {
	const heroCount = Math.max(4, Math.round(count * 0.15));
	const mediumCount = Math.round(count * 0.35);
	if (index < heroCount) return 'hero';
	if (index < heroCount + mediumCount) return 'medium';
	return 'pinpoint';
}

/** Create a uniformly distributed, constant-luminance parallax starfield. */
export function createStarfield(
	width: number,
	height: number,
	rng: () => number = Math.random
): StarfieldState {
	const w = Math.max(1, width);
	const h = Math.max(1, height);
	const count = computeStarCount(w, h);
	const stars: Star[] = [];
	const heroes: Star[] = [];

	for (let i = 0; i < count; i++) {
		const tier = pickTier(i, count);
		const star = makeStar(w, h, tier, heroes, rng);
		stars.push(star);
		if (tier === 'hero') heroes.push(star);
	}

	return { width: w, height: h, stars };
}

/**
 * Resize the starfield cleanly while preserving existing star positions and
 * maintaining target spatial density for the new viewport dimensions.
 */
export function resizeStarfield(
	state: StarfieldState,
	newWidth: number,
	newHeight: number,
	rng: () => number = Math.random
): StarfieldState {
	const w = Math.max(1, newWidth);
	const h = Math.max(1, newHeight);
	const scaleX = state.width > 0 ? w / state.width : 1;
	const scaleY = state.height > 0 ? h / state.height : 1;
	const targetCount = computeStarCount(w, h);

	const stars = state.stars.map((s) => ({
		...s,
		x: s.x * scaleX,
		y: s.y * scaleY
	}));

	if (stars.length > targetCount) {
		stars.length = targetCount;
	} else if (stars.length < targetCount) {
		const heroes = stars.filter((s) => s.tier === 'hero');
		for (let i = stars.length; i < targetCount; i++) {
			const tier = pickTier(i, targetCount);
			const added = makeStar(w, h, tier, heroes, rng);
			stars.push(added);
			if (tier === 'hero') heroes.push(added);
		}
	}

	state.width = w;
	state.height = h;
	state.stars = stars;
	return state;
}

function wrapCoord(val: number, span: number, pad: number): number {
	const total = span + pad * 2;
	if (total <= 0) return 0;
	return (((val + pad) % total) + total) % total - pad;
}

/** Advance every star smoothly using toroidal edge-padded wrap-around. */
export function stepStarfield(state: StarfieldState, dtSec: number): void {
	if (!Number.isFinite(dtSec) || dtSec <= 0) return;
	const dt = Math.min(dtSec, 0.1);
	const { width, height, stars } = state;

	for (const star of stars) {
		const pad = star.tier === 'pinpoint' ? Math.max(2, star.size) : Math.max(4, star.size + 1);
		star.x = wrapCoord(star.x + star.vx * dt, width, pad);
		star.y = wrapCoord(star.y + star.vy * dt, height, pad);
	}
}
