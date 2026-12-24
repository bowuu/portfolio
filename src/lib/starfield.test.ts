import { describe, expect, it } from 'vitest';
import {
	computeStarCount,
	createStarfield,
	resizeStarfield,
	stepStarfield
} from './starfield';

function makeSeededRng(seed = 42): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return s / 0x100000000;
	};
}

describe('starfield', () => {
	it('scales star count cleanly across viewport resolutions', () => {
		expect(computeStarCount(0, 0)).toBe(50);
		expect(computeStarCount(390, 844)).toBe(50);
		expect(computeStarCount(1920, 1080)).toBe(109);
		expect(computeStarCount(2560, 1440)).toBe(180);
		expect(computeStarCount(3840, 2160)).toBe(180);
	});

	it('creates moving grayscale stars across all tiers including pure white heroes', () => {
		const state = createStarfield(1920, 1080, makeSeededRng(7));
		expect(state.stars.length).toBe(109);

		const heroes = state.stars.filter((s) => s.tier === 'hero');
		const mediums = state.stars.filter((s) => s.tier === 'medium');
		const pinpoints = state.stars.filter((s) => s.tier === 'pinpoint');
		expect(heroes.length).toBeGreaterThanOrEqual(4);
		expect(mediums.length).toBeGreaterThan(0);
		expect(pinpoints.length).toBeGreaterThan(0);

		for (const star of state.stars) {
			expect(star.vx).toBeGreaterThan(0);
			expect(star.vy).toBeGreaterThan(0);
			expect(star.color).toMatch(/^#([0-9a-f]{2})\1\1$/);
			expect(star.x).toBeGreaterThanOrEqual(0);
			expect(star.x).toBeLessThanOrEqual(1920);
			expect(star.y).toBeGreaterThanOrEqual(0);
			expect(star.y).toBeLessThanOrEqual(1080);
		}
		for (const hero of heroes) {
			expect(hero.color).toBe('#ffffff');
		}
	});

	it('moves every star on both axes and wraps cleanly past viewport edges', () => {
		const state = createStarfield(1280, 720, makeSeededRng(99));
		const before = state.stars.map((s) => ({ x: s.x, y: s.y }));

		stepStarfield(state, 0.05);

		for (let i = 0; i < state.stars.length; i++) {
			expect(state.stars[i].x).not.toBe(before[i].x);
			expect(state.stars[i].y).not.toBe(before[i].y);
		}

		// Force a star past the right/bottom edge and confirm padded wrap-around.
		const target = state.stars[0];
		target.x = 1279;
		target.y = 719;
		target.vx = 120;
		target.vy = 120;
		stepStarfield(state, 0.25); // clamped to 0.1s -> +12px past edge

		const pad = target.tier === 'pinpoint' ? Math.max(2, target.size) : Math.max(4, target.size + 1);
		expect(target.x).toBeGreaterThanOrEqual(-pad);
		expect(target.x).toBeLessThanOrEqual(1280 + pad);
		expect(target.y).toBeGreaterThanOrEqual(-pad);
		expect(target.y).toBeLessThanOrEqual(720 + pad);
	});

	it('clamps invalid dt and preserves valid star counts on resize', () => {
		const rng = makeSeededRng(123);
		const state = createStarfield(1920, 1080, rng);
		const snap = state.stars.map((s) => ({ x: s.x, y: s.y }));

		stepStarfield(state, 0);
		stepStarfield(state, -1);
		stepStarfield(state, Number.NaN);
		expect(state.stars.map((s) => ({ x: s.x, y: s.y }))).toEqual(snap);

		resizeStarfield(state, 390, 844, rng);
		expect(state.stars.length).toBe(50);
		for (const star of state.stars) {
			expect(star.x).toBeGreaterThanOrEqual(0);
			expect(star.x).toBeLessThanOrEqual(390);
			expect(star.y).toBeGreaterThanOrEqual(0);
			expect(star.y).toBeLessThanOrEqual(844);
		}

		resizeStarfield(state, 2560, 1440, rng);
		expect(state.stars.length).toBe(180);
	});
});
