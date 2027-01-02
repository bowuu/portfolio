import { describe, expect, it } from 'vitest';
import {
	ABL_STEPS,
	ABL_STEP_DURATION_SEC,
	CLIPPING_BLACK_LEVELS,
	CLIPPING_WHITE_LEVELS,
	GAMMA_TARGETS,
	PANEL_TEST_GROUPS,
	PANEL_TEST_MODES,
	ZONE_SWEEP_HALF_CYCLE_SEC,
	computeAblRect,
	computeZoneSweepState,
	drawChroma444Pattern,
	drawSubtitleBloomFrame,
	gammaMatchByte,
	getAblStep,
	getSubtitleCue
} from './panelTests';

describe('panelTests catalog & calibration math', () => {
	it('defines unique grouped modes with every group populated', () => {
		const ids = PANEL_TEST_MODES.map((m) => m.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(PANEL_TEST_MODES.length).toBeGreaterThanOrEqual(25);

		const groupIds = new Set(PANEL_TEST_GROUPS.map((g) => g.id));
		for (const mode of PANEL_TEST_MODES) {
			expect(groupIds.has(mode.group)).toBe(true);
			if (mode.menuLabel !== undefined) {
				expect(mode.menuLabel.length).toBeGreaterThan(0);
				expect(mode.menuLabel.length).toBeLessThanOrEqual(34);
			}
		}
		for (const group of PANEL_TEST_GROUPS) {
			expect(PANEL_TEST_MODES.some((m) => m.group === group.id)).toBe(true);
		}
	});

	it('defines complete near-black (0-20) and near-white (235-255) clipping scales', () => {
		expect(CLIPPING_BLACK_LEVELS[0]).toBe(0);
		expect(CLIPPING_BLACK_LEVELS[CLIPPING_BLACK_LEVELS.length - 1]).toBe(20);
		expect(CLIPPING_BLACK_LEVELS.length).toBe(21);
		expect(CLIPPING_WHITE_LEVELS[0]).toBe(235);
		expect(CLIPPING_WHITE_LEVELS[CLIPPING_WHITE_LEVELS.length - 1]).toBe(255);
		expect(CLIPPING_WHITE_LEVELS.length).toBe(21);
	});

	it('computes accurate gamma matching byte values at 50% linear luminance', () => {
		expect(GAMMA_TARGETS).toEqual([1.8, 2.0, 2.2, 2.4]);
		expect(gammaMatchByte(1.8, 0.5)).toBe(174);
		expect(gammaMatchByte(2.0, 0.5)).toBe(180);
		expect(gammaMatchByte(2.2, 0.5)).toBe(186);
		expect(gammaMatchByte(2.4, 0.5)).toBe(191);
		expect(gammaMatchByte(0, 0.5)).toBe(128);
		expect(gammaMatchByte(2.2, -1)).toBe(0);
		expect(gammaMatchByte(2.2, 2)).toBe(255);
	});

	it('computes exact-area centered ABL rectangles across portrait and landscape viewports', () => {
		for (const [vw, vh] of [[1920, 1080], [390, 844]] as const) {
			for (const frac of ABL_STEPS) {
				const rect = computeAblRect(vw, vh, frac);
				const areaRatio = (rect.w * rect.h) / (vw * vh);
				expect(areaRatio).toBeCloseTo(frac, 5);
				expect(rect.x).toBeGreaterThanOrEqual(0);
				expect(rect.y).toBeGreaterThanOrEqual(0);
				expect(rect.x + rect.w).toBeCloseTo(vw - rect.x, 5);
				expect(rect.y + rect.h).toBeCloseTo(vh - rect.y, 5);
			}
		}

		expect(getAblStep(0).fraction).toBe(0.05);
		expect(getAblStep(ABL_STEP_DURATION_SEC * 2 + 0.1).fraction).toBe(0.25);
		expect(getAblStep(ABL_STEP_DURATION_SEC * 4 + 0.5).label).toBe('100% APL');
		expect(getAblStep(ABL_STEP_DURATION_SEC * ABL_STEPS.length + 0.01).index).toBe(0);
	});

	it('alternates vertical and horizontal zone sweep axes cleanly', () => {
		const vStart = computeZoneSweepState(0);
		const vMid = computeZoneSweepState(ZONE_SWEEP_HALF_CYCLE_SEC * 0.5);
		const hStart = computeZoneSweepState(ZONE_SWEEP_HALF_CYCLE_SEC + 0.01);
		const wrap = computeZoneSweepState(ZONE_SWEEP_HALF_CYCLE_SEC * 2 + 0.1);

		expect(vStart.axis).toBe('vertical');
		expect(vStart.progress).toBeCloseTo(0, 5);
		expect(vMid.axis).toBe('vertical');
		expect(vMid.progress).toBeCloseTo(0.5, 5);
		expect(hStart.axis).toBe('horizontal');
		expect(hStart.progress).toBeGreaterThan(0);
		expect(wrap.axis).toBe('vertical');
	});

	it('cycles active letterbox subtitle lines and blank dark pauses', () => {
		const first = getSubtitleCue(0.1);
		expect(first.active).toBe(true);
		expect(first.lines.length).toBeGreaterThan(0);

		const pause = getSubtitleCue(3.0);
		expect(pause.active).toBe(false);
		expect(pause.lines).toEqual([]);

		const multiline = getSubtitleCue(7.5);
		expect(multiline.active).toBe(true);
		expect(multiline.lines.length).toBe(2);
	});

	it('guards degenerate tiny canvas sizes in drawChroma444Pattern', () => {
		const createImageDataCalls: Array<[number, number]> = [];
		const stubCtx = {
			fillStyle: '',
			imageSmoothingEnabled: true,
			font: '',
			textAlign: '',
			textBaseline: '',
			fillRect() {},
			save() {},
			restore() {},
			fillText() {},
			measureText: () => ({ width: 20 }),
			createImageData(w: number, h: number) {
				createImageDataCalls.push([w, h]);
				return { data: new Uint8ClampedArray(w * h * 4) };
			},
			putImageData() {},
		} as unknown as CanvasRenderingContext2D;

		drawChroma444Pattern(stubCtx, 0, 10, 1);
		drawChroma444Pattern(stubCtx, 2, 2, 1);
		for (const [w, h] of createImageDataCalls) {
			expect(w).toBeGreaterThan(0);
			expect(h).toBeGreaterThan(0);
		}
	});

	it('positions letterbox subtitles above the floating Panel Tests HUD band', () => {
		const yPositions: number[] = [];
		const stubCtx = {
			fillStyle: '',
			font: '',
			textAlign: '',
			textBaseline: '',
			save() {},
			restore() {},
			fillRect() {},
			fillText(_text: string, _x: number, y: number) {
				yPositions.push(y);
			},
		} as unknown as CanvasRenderingContext2D;

		drawSubtitleBloomFrame(stubCtx, 2560, 1600, 2, 0.2);
		expect(yPositions.length).toBe(1);
		expect(yPositions[0]).toBeLessThanOrEqual(1600 - 120 * 2);

		yPositions.length = 0;
		drawSubtitleBloomFrame(stubCtx, 750, 1624, 2, 0.2);
		expect(yPositions[0]).toBeLessThanOrEqual(1624 - 120 * 2);
	});
});
