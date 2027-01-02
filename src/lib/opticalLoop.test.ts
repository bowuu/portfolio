import { describe, expect, it } from 'vitest';
import {
	ARM_DELAY_MS,
	CALIBRATION_GAP_MAX_MS,
	CALIBRATION_GAP_MS,
	CALIBRATION_GAP_QUIET_MS,
	CALIBRATION_SWEEP_MS,
	DEFAULT_OPTICAL_CONFIG,
	OPTICAL_PROBE_CANDIDATES,
	OUTLIER_MAX_MS,
	OUTLIER_MIN_MS,
	SETTLE_DWELL_MAX_MS,
	SETTLE_DWELL_MIN_MS,
	SETTLE_QUIET_MS,
	SETTLE_TIMEOUT_MS,
	STIMULUS_MAX_DURATION_MS,
	STIMULUS_MAX_FRAMES,
	CALIBRATION_EARLY_COUNTS,
	CALIBRATION_EARLY_MS,
	checkAndUpdateAxis,
	computeDeltaMs,
	computeHistogramBins,
	computeOpticalStats,
	createAxisTracker,
	createOpticalStateMachine,
	createSeededRng,
	detectCoarsenedTimestamps,
	formatSignedDelta,
	generateBlocksRgba,
	generateGratingRgba,
	generateNonAdjacentNoiseRgba,
	generateSpeckleRgba,
	generateStimulusPattern,
	getAxisAngleDeg,
	getBlockCellPx,
	getChannelRgb,
	getDirectionConsistencyPct,
	getGratingPeriodPx,
	getSpeckleCellPx,
	isStrongCalibration,
	resolveEventTimestamp,
	sampleRefreshRateHz,
	scoreCalibrationPair,
} from './opticalLoop';

function horizontalAutocorr(rgba: Uint8ClampedArray, w: number, h: number, lag: number): number {
	const rows = Math.min(h, 64);
	let sum = 0;
	for (let y = 0; y < rows; y++) {
		const rowOff = y * w * 4;
		for (let x = 0; x < w; x++) sum += rgba[rowOff + x * 4] / 255;
	}
	const mean = sum / (rows * w);
	let num = 0;
	let den = 0;
	for (let y = 0; y < rows; y++) {
		const rowOff = y * w * 4;
		for (let x = 0; x < w; x++) {
			const a = rgba[rowOff + x * 4] / 255 - mean;
			const b = rgba[rowOff + ((x + lag) % w) * 4] / 255 - mean;
			num += a * b;
			den += a * a;
		}
	}
	return den > 0 ? num / den : 0;
}

function runPairedCalibration(sm: ReturnType<typeof createOpticalStateMachine>, startNow: number, dxPerSweep = 4, dyPerSweep = 0): number {
	let now = startNow;
	sm.arm(now);
	now += ARM_DELAY_MS;
	expect(sm.onFrame(now, now).type).toBe('arm_complete');
	expect(sm.state).toBe('CALIBRATING');
	expect(sm.calibrationPhase).toBe('pos');

	// +X sweep
	now += 8;
	expect(sm.onFrame(now, now).type).toBe('none');
	expect(sm.shouldDrawStimulus).toBe(true);
	sm.onPointerDelta(dxPerSweep, dyPerSweep, now, now);
	now += CALIBRATION_SWEEP_MS;
	sm.onFrame(now, now);
	expect(sm.calibrationPhase).toBe('gap');

	// Gap settle
	now += CALIBRATION_GAP_MS;
	sm.onFrame(now, now);
	expect(sm.calibrationPhase).toBe('neg');

	// -X sweep
	now += 8;
	sm.onFrame(now, now);
	sm.onPointerDelta(-dxPerSweep, -dyPerSweep, now, now);
	now += CALIBRATION_SWEEP_MS;
	const calEvt = sm.onFrame(now, now);
	expect(calEvt.type).toBe('calibration_ok');
	expect(sm.state).toBe('SETTLE_GATE');
	return now;
}

describe('opticalLoop stimulus generators', () => {
	it('generates default 2D binary blocks (Casiez scale) with isotropic edges and non-negative autocorrelation', () => {
		expect(DEFAULT_OPTICAL_CONFIG.pattern).toBe('blocks');
		const blocks = generateStimulusPattern(280, 'blocks', 2, 'white', 42);
		expect(blocks.pattern).toBe('blocks');
		expect(blocks.meanLuminance).toBeGreaterThan(0.42);
		expect(blocks.meanLuminance).toBeLessThan(0.58);
		expect(horizontalAutocorr(blocks.rgba, blocks.width, blocks.height, 1)).toBeGreaterThan(0.6);
		expect(horizontalAutocorr(blocks.rgba, blocks.width, blocks.height, 2)).toBeGreaterThan(0.25);

		// Confirm vertical gradient exists (isotropic 2D, unlike 1D vertical gratings)
		let gySq = 0;
		for (let y = 0; y < blocks.height; y++) {
			const ny = (y + 1) % blocks.height;
			for (let x = 0; x < blocks.width; x++) {
				const a = blocks.rgba[(y * blocks.width + x) * 4] / 255;
				const b = blocks.rgba[(ny * blocks.width + x) * 4] / 255;
				gySq += (b - a) * (b - a);
			}
		}
		expect(Math.sqrt(gySq / (blocks.width * blocks.height))).toBeGreaterThan(0.3);

		const fineBlocks = generateBlocksRgba(200, 1, 'red', 7);
		for (let i = 0; i < fineBlocks.rgba.length; i += 4) {
			expect(fineBlocks.rgba[i + 1]).toBe(0);
			expect(fineBlocks.rgba[i + 2]).toBe(0);
			expect(fineBlocks.rgba[i + 3]).toBe(255);
		}
	});

	it('generates raised-cosine gratings and smoothed 2D speckle with strong positive lag-2 autocorrelation', () => {
		const grating = generateGratingRgba(280, 280, 2, 'white');
		expect(grating.meanLuminance).toBeGreaterThan(0.45);
		expect(grating.meanLuminance).toBeLessThan(0.55);
		expect(horizontalAutocorr(grating.rgba, grating.width, grating.height, 1)).toBeGreaterThan(0.85);
		expect(horizontalAutocorr(grating.rgba, grating.width, grating.height, 2)).toBeGreaterThan(0.65);

		const speckle = generateSpeckleRgba(280, 2, 'white', 42);
		expect(speckle.meanLuminance).toBeGreaterThan(0.42);
		expect(speckle.meanLuminance).toBeLessThan(0.58);
		expect(horizontalAutocorr(speckle.rgba, speckle.width, speckle.height, 1)).toBeGreaterThan(0.75);
		expect(horizontalAutocorr(speckle.rgba, speckle.width, speckle.height, 2)).toBeGreaterThan(0.42);
	});

	it('retains legacy tileable non-adjacent binary noise generator and RGB channels', () => {
		const buf = generateNonAdjacentNoiseRgba(64, 64, 1, 'white', 12345);
		expect(buf.width).toBe(64);
		expect(buf.height).toBe(64);
		expect(buf.density).toBeGreaterThan(0.28);
		expect(buf.density).toBeLessThan(0.45);

		for (let y = 0; y < buf.rows; y++) {
			for (let x = 0; x < buf.cols; x++) {
				if (buf.grid[y * buf.cols + x] === 1) {
					expect(buf.grid[y * buf.cols + ((x + 1) % buf.cols)]).toBe(0);
					expect(buf.grid[((y + 1) % buf.rows) * buf.cols + x]).toBe(0);
				}
			}
		}

		const rgBuf = generateGratingRgba(128, 64, 2, 'rg');
		const redBuf = generateSpeckleRgba(128, 2, 'red', 7);
		for (let i = 0; i < rgBuf.rgba.length; i += 4) {
			expect(rgBuf.rgba[i + 2]).toBe(0);
			expect(rgBuf.rgba[i + 3]).toBe(255);
		}
		for (let i = 0; i < redBuf.rgba.length; i += 4) {
			expect(redBuf.rgba[i + 1]).toBe(0);
			expect(redBuf.rgba[i + 2]).toBe(0);
			expect(redBuf.rgba[i + 3]).toBe(255);
		}
	});
});

describe('opticalLoop statistics, histogram & timing helpers', () => {
	it('computes accurate quantiles, IQR, mean, and sample std dev', () => {
		expect(computeOpticalStats([])).toBeNull();

		const single = computeOpticalStats([21.5]);
		expect(single).toMatchObject({
			count: 1,
			min: 21.5,
			max: 21.5,
			mean: 21.5,
			median: 21.5,
			iqr: 0,
			stdDev: 0,
		});

		const stats = computeOpticalStats([10, 20, 30, 40, 50]);
		expect(stats).not.toBeNull();
		expect(stats!.median).toBeCloseTo(30, 5);
		expect(stats!.p25).toBeCloseTo(20, 5);
		expect(stats!.p75).toBeCloseTo(40, 5);
		expect(stats!.iqr).toBeCloseTo(20, 5);
		expect(stats!.mean).toBeCloseTo(30, 5);
		expect(stats!.stdDev).toBeCloseTo(Math.sqrt(250), 5);
		expect(stats!.p5).toBeCloseTo(12, 5);
		expect(stats!.p95).toBeCloseTo(48, 5);
	});

	it('computes signed A/B deltas and shared-axis histograms', () => {
		const runA = computeOpticalStats([30, 31, 32, 33, 34])!;
		const runB = computeOpticalStats([28, 29, 29.6, 30, 31])!;
		expect(computeDeltaMs(runB, runA)).toBeCloseTo(-2.4, 5);
		expect(formatSignedDelta(-2.4)).toBe('Δ -2.4 ms');
		expect(formatSignedDelta(1.85)).toBe('Δ +1.9 ms');
		expect(formatSignedDelta(0.02)).toBe('Δ 0.0 ms');

		const hist = computeHistogramBins([28, 29, 29.6, 30, 31], [30, 31, 32, 33, 34]);
		expect(hist).not.toBeNull();
		expect(hist!.bins.reduce((s, b) => s + b.primaryCount, 0)).toBe(5);
		expect(hist!.bins.reduce((s, b) => s + b.baselineCount, 0)).toBe(5);
		expect(hist!.minMs).toBeLessThanOrEqual(28);
		expect(hist!.maxMs).toBeGreaterThanOrEqual(34);
	});

	it('validates clock domain alignment, coarsening detection, and refresh rate estimator', () => {
		expect(resolveEventTimestamp(1002.4, 1005.1)).toEqual({ timestamp: 1002.4, synced: true });
		expect(resolveEventTimestamp(1766368721000, 1005.1)).toEqual({ timestamp: 1005.1, synced: false });
		expect(resolveEventTimestamp(0, 1005.1)).toEqual({ timestamp: 1005.1, synced: false });

		expect(detectCoarsenedTimestamps([100, 200, 300, 400, 500, 600])).toBe(true);
		expect(detectCoarsenedTimestamps([10, 11, 12, 13, 14, 15])).toBe(true);
		expect(detectCoarsenedTimestamps([10.1, 11.4, 12.7, 13.2, 14.8, 15.3])).toBe(false);

		expect(sampleRefreshRateHz([6.94, 6.95, 6.94])).toBeNull();
		const hz144 = sampleRefreshRateHz(new Array(20).fill(1000 / 144));
		expect(hz144).toBeCloseTo(144, 1);
	});
});

describe('opticalLoop axis consistency tracker', () => {
	it('locks arbitrary mounting angles (90 deg rotated) and rejects opposite drift', () => {
		const tracker = createAxisTracker();
		expect(checkAndUpdateAxis(tracker, 0, 3, 1).consistent).toBe(true);
		expect(checkAndUpdateAxis(tracker, 0, -2, -1).consistent).toBe(true);
		expect(checkAndUpdateAxis(tracker, 0, 4, 1).consistent).toBe(true);
		expect(getAxisAngleDeg(tracker)).toBeCloseTo(90, 1);

		expect(checkAndUpdateAxis(tracker, 0, -3, 1).consistent).toBe(false);
		expect(getDirectionConsistencyPct(tracker)).toBeCloseTo(50, 1);
	});
});

describe('opticalLoop state machine', () => {
	it('runs paired +X/-X calibration (including 90° rotated sensor), dwell, alternating trials, and completes', () => {
		const sm = createOpticalStateMachine(
			{ ...DEFAULT_OPTICAL_CONFIG, trials: 25, stepSpeed: 2, minCounts: 2 },
			createSeededRng(42)
		);
		let now = runPairedCalibration(sm, 1000, 0, 5);
		expect(getAxisAngleDeg(sm.axisTracker)).toBeCloseTo(90, 1);
		expect(sm.settleDwellTargetMs).toBeGreaterThanOrEqual(SETTLE_DWELL_MIN_MS);
		expect(sm.settleDwellTargetMs).toBeLessThanOrEqual(SETTLE_DWELL_MAX_MS);

		let prevDir: number | null = null;
		for (let i = 0; i < 25; i++) {
			now += SETTLE_DWELL_MAX_MS + SETTLE_QUIET_MS + 10;
			const startEvt = sm.onFrame(now, now);
			expect(startEvt.type).toBe('settle_ready');
			if (prevDir !== null) expect(sm.currentDir).toBe(-prevDir);
			prevDir = sm.currentDir;

			const latencyMs = 24 + (i % 5);
			const resp = sm.onPointerDelta(0, sm.currentDir * 3, now + latencyMs, now + latencyMs);
			if (i < 24) {
				expect(resp.type).toBe('trial_accepted');
				expect(resp.sampleMs).toBeCloseTo(latencyMs, 5);
			} else {
				expect(resp.type).toBe('complete');
				expect(sm.state).toBe('COMPLETE');
			}
			now += latencyMs;
		}
		expect(sm.samples.length).toBe(25);
		expect(sm.rejected.total).toBe(0);
	});

	it('pauses with diagnostic message on zero counts or non-antiparallel paired calibration', () => {
		const smZero = createOpticalStateMachine(DEFAULT_OPTICAL_CONFIG, createSeededRng(1));
		let now = 0;
		smZero.arm(now);
		now += ARM_DELAY_MS;
		smZero.onFrame(now, now);
		now += CALIBRATION_SWEEP_MS;
		smZero.onFrame(now, now);
		now += CALIBRATION_GAP_MS;
		smZero.onFrame(now, now);
		now += CALIBRATION_SWEEP_MS;
		const failZero = smZero.onFrame(now, now);
		expect(failZero.type).toBe('calibration_failed');
		expect(smZero.state).toBe('DIAGNOSTIC_PAUSE');
		expect(smZero.lastMessage).toContain('Auto-Find');
		expect(smZero.calibrationDiag).toEqual({ posMag: 0, negMag: 0, cosSim: null, score: 0, passed: false });

		// Same direction during both +X and -X sweeps fails antiparallel verification
		const smDrift = createOpticalStateMachine(DEFAULT_OPTICAL_CONFIG, createSeededRng(3));
		now = 0;
		smDrift.arm(now);
		now += ARM_DELAY_MS;
		smDrift.onFrame(now, now);
		smDrift.onPointerDelta(5, 0, now + 10, now + 10);
		now += CALIBRATION_SWEEP_MS;
		smDrift.onFrame(now, now);
		now += CALIBRATION_GAP_MS;
		smDrift.onFrame(now, now);
		smDrift.onPointerDelta(5, 0, now + 10, now + 10);
		now += CALIBRATION_SWEEP_MS;
		const failDrift = smDrift.onFrame(now, now);
		expect(failDrift.type).toBe('calibration_failed');
		expect(smDrift.state).toBe('DIAGNOSTIC_PAUSE');
		expect(smDrift.calibrationDiag?.passed).toBe(false);
		expect(smDrift.calibrationDiag?.cosSim).toBeCloseTo(1, 5);
	});

	it('extends adaptive calibration gap while +X pipeline tail counts are still arriving and scores probe pairs', () => {
		const sm = createOpticalStateMachine(DEFAULT_OPTICAL_CONFIG, createSeededRng(11));
		let now = 0;
		sm.arm(now, 0);
		expect(sm.onFrame(now, now).type).toBe('arm_complete');
		sm.onPointerDelta(8, 0, now + 10, now + 10);
		now += CALIBRATION_SWEEP_MS;
		sm.onFrame(now, now);
		expect(sm.calibrationPhase).toBe('gap');

		// Residual +X count arrives 80 ms into gap (> 100 ms min - 60 ms quiet) -> stays in gap until quiet!
		now += 80;
		sm.onPointerDelta(4, 0, now, now);
		now += 25; // 105 ms elapsed, only 25 ms quiet
		sm.onFrame(now, now);
		expect(sm.calibrationPhase).toBe('gap');

		// After quiet window completes, transitions cleanly to neg without leaking +X tail into calNegDx
		now += CALIBRATION_GAP_QUIET_MS;
		sm.onFrame(now, now);
		expect(sm.calibrationPhase).toBe('neg');

		sm.onPointerDelta(-10, 0, now + 10, now + 10);
		now += CALIBRATION_SWEEP_MS;
		expect(sm.onFrame(now, now).type).toBe('calibration_ok');
		expect(isStrongCalibration(sm.calibrationDiag)).toBe(true);

		// Cap ensures continuous tremor during gap cannot stall forever
		const smCap = createOpticalStateMachine(DEFAULT_OPTICAL_CONFIG, createSeededRng(12));
		now = 0;
		smCap.arm(now, 0);
		smCap.onFrame(now, now);
		now += CALIBRATION_SWEEP_MS;
		smCap.onFrame(now, now);
		expect(smCap.calibrationPhase).toBe('gap');
		for (let t = 30; t < CALIBRATION_GAP_MAX_MS; t += 30) {
			smCap.onPointerDelta(1, 0, now + t, now + t);
			smCap.onFrame(now + t, now + t);
		}
		smCap.onFrame(now + CALIBRATION_GAP_MAX_MS, now + CALIBRATION_GAP_MAX_MS);
		expect(smCap.calibrationPhase).toBe('neg');

		// Probe scoring & candidate coverage checks
		expect(OPTICAL_PROBE_CANDIDATES.length).toBeGreaterThanOrEqual(6);
		expect(OPTICAL_PROBE_CANDIDATES.some((c) => c.pattern === 'noise' && c.pitch === 1)).toBe(true);
		expect(OPTICAL_PROBE_CANDIDATES.some((c) => c.channel === 'red')).toBe(true);
		expect(scoreCalibrationPair(10, 0, -10, 0).score).toBeCloseTo(10, 5);
		expect(scoreCalibrationPair(10, 0, -3, 0).score).toBeCloseTo(3, 5);
		expect(scoreCalibrationPair(10, 0, 10, 0).passed).toBe(false);
		expect(scoreCalibrationPair(1, 0, -1, 0).passed).toBe(false);
	});

	it('tolerates isolated 1-count flicker in SETTLE_GATE when minCounts=2 and times out on continuous drift', () => {
		const sm = createOpticalStateMachine({ ...DEFAULT_OPTICAL_CONFIG, minCounts: 2 }, createSeededRng(2));
		let now = runPairedCalibration(sm, 0, 4, 0);

		// Isolated 1-count jitter does NOT reset quiet hold
		now += SETTLE_DWELL_MAX_MS;
		sm.onPointerDelta(1, 0, now - 30, now - 30);
		expect(sm.onFrame(now, now).type).toBe('settle_ready');

		// Continuous >=2-count hand drift prevents quiet hold and pauses at 3s
		const sm2 = createOpticalStateMachine({ ...DEFAULT_OPTICAL_CONFIG, minCounts: 2 }, createSeededRng(4));
		now = runPairedCalibration(sm2, 0, 4, 0);
		let timeoutEvt = sm2.onFrame(now + 20, now + 20);
		for (let t = 50; t <= SETTLE_TIMEOUT_MS + 100; t += 50) {
			sm2.onPointerDelta(2, 0, now + t, now + t);
			timeoutEvt = sm2.onFrame(now + t + 10, now + t + 10);
			if (timeoutEvt.type === 'settle_timeout') break;
		}
		expect(timeoutEvt.type).toBe('settle_timeout');
		expect(sm2.state).toBe('DIAGNOSTIC_PAUSE');
	});

	it('ignores sub-scanout micro-shakes without aborting trial, moves full ms duration, and reports PARTIAL on retry cap', () => {
		const sm = createOpticalStateMachine(
			{ ...DEFAULT_OPTICAL_CONFIG, trials: 25, minCounts: 2 },
			createSeededRng(99)
		);
		let now = runPairedCalibration(sm, 0, 5, 0);

		// Start trial 1 -> sub-1.5ms micro-shake is ignored (trial stays active!)
		now += SETTLE_DWELL_MAX_MS + 10;
		sm.onFrame(now, now);
		const fastEvt = sm.onPointerDelta(2, 0, now + (OUTLIER_MIN_MS - 0.5), now + 1);
		expect(fastEvt.type).toBe('none');
		expect(sm.state).toBe('STIMULUS_ACTIVE');
		expect(sm.rejected.fast).toBe(1);
		expect(sm.rejected.total).toBe(0);

		// Stimulus keeps moving continuously across >20 frames at 240Hz (~4ms/frame) up to STIMULUS_MAX_DURATION_MS
		let f = 1;
		while (f * 4 < STIMULUS_MAX_DURATION_MS - 8) {
			sm.onFrame(now + f * 4, now + f * 4);
			f++;
		}
		expect(sm.stimulusFrames).toBeGreaterThan(25);

		// 2-count filter cancels +1/-1 jitter then accepts on cumulative >= 2
		const jitterA = sm.onPointerDelta(sm.currentDir * 1, 0, now + 18, now + 18);
		expect(jitterA.type).toBe('none');
		const jitterB = sm.onPointerDelta(-sm.currentDir * 1, 0, now + 19, now + 19);
		expect(jitterB.type).toBe('none');
		expect(sm.onPointerDelta(sm.currentDir * 1, 0, now + 20, now + 20).type).toBe('none');
		const accepted = sm.onPointerDelta(sm.currentDir * 1, 0, now + 21, now + 21);
		expect(accepted.type).toBe('trial_accepted');
		expect(accepted.sampleMs).toBeCloseTo(21, 5);

		// Exhaust retry cap via timeouts -> distinct PARTIAL state (not COMPLETE)
		for (let r = 0; r < sm.maxRetries; r++) {
			now += SETTLE_DWELL_MAX_MS + 10;
			sm.onFrame(now, now);
			const tEvt = sm.onFrame(now + OUTLIER_MAX_MS + 1, now + OUTLIER_MAX_MS + 1);
			if (tEvt.type === 'partial') {
				expect(sm.state).toBe('PARTIAL');
				break;
			}
			now += OUTLIER_MAX_MS + 1;
		}
		expect(sm.state).toBe('PARTIAL');
		expect(sm.rejected.timeout).toBe(sm.maxRetries);
	});

	it('covers sizing/channel helpers, pattern dispatch, invalid stats, and axis guard thresholds', () => {
		expect(getChannelRgb('white')).toEqual([255, 255, 255]);
		expect(getChannelRgb('rg')).toEqual([255, 255, 0]);
		expect(getChannelRgb('red')).toEqual([255, 0, 0]);
		expect(getBlockCellPx(1)).toBeLessThan(getBlockCellPx(2));
		expect(getBlockCellPx(2)).toBeLessThan(getBlockCellPx(3));
		expect(getGratingPeriodPx(1)).toBeLessThan(getGratingPeriodPx(3));
		expect(getSpeckleCellPx(1)).toBeLessThan(getSpeckleCellPx(3));

		for (const p of ['blocks', 'speckle', 'noise', 'grating'] as const) {
			const res = generateStimulusPattern(64, p, 2, 'white', 9);
			expect(res.pattern).toBe(p);
			expect(res.rgba.length).toBe(res.width * res.height * 4);
		}

		expect(computeOpticalStats([Number.NaN, -5, Number.POSITIVE_INFINITY])).toBeNull();
		expect(formatSignedDelta(Number.NaN)).toBe('-- ms');
		expect(computeHistogramBins([])).toBeNull();
		const identicalHist = computeHistogramBins([20, 20, 20]);
		expect(identicalHist).not.toBeNull();
		expect(identicalHist!.bins.length).toBeGreaterThanOrEqual(6);
		expect(identicalHist!.bins.reduce((s, b) => s + b.baselineCount, 0)).toBe(0);

		expect(detectCoarsenedTimestamps([10, 20, 30])).toBe(false);
		expect(sampleRefreshRateHz([0.5, 1, 200, Number.NaN, 16, 16, 16, 16, 16, 16, 16])).toBeNull();
		expect(sampleRefreshRateHz(new Array(10).fill(50))).toBeCloseTo(20, 2);

		const tracker = createAxisTracker();
		expect(getAxisAngleDeg(tracker)).toBeNull();
		expect(getDirectionConsistencyPct(tracker)).toBeNull();
		expect(checkAndUpdateAxis(tracker, 0, 0, 1)).toEqual({ consistent: false, cosSim: null, mag: 0 });
		expect(checkAndUpdateAxis(tracker, 3, 0, 1).consistent).toBe(true);
		expect(getAxisAngleDeg(tracker)).toBeNull(); // still only 1 sample
		expect(checkAndUpdateAxis(tracker, -3, 0, 1).consistent).toBe(true); // samples < 2 -> not enforced yet
		expect(getDirectionConsistencyPct(tracker)).toBeNull();
	});

	it('supports early calibration completion, weak one-sided failures, axis/late rejects, frame cap, abort, and reset', () => {
		// Early shortcut when CALIBRATION_EARLY_COUNTS arrive after CALIBRATION_EARLY_MS
		const smEarly = createOpticalStateMachine(DEFAULT_OPTICAL_CONFIG, createSeededRng(7));
		let now = 0;
		smEarly.arm(now, 0);
		smEarly.onFrame(now, now);
		smEarly.onPointerDelta(CALIBRATION_EARLY_COUNTS, 0, now + 10, now + 10);
		now += CALIBRATION_EARLY_MS;
		smEarly.onFrame(now, now);
		expect(smEarly.calibrationPhase).toBe('gap');

		// Weak one-sided calibration failure (+X strong, -X zero)
		now += CALIBRATION_GAP_MAX_MS;
		smEarly.onFrame(now, now);
		expect(smEarly.calibrationPhase).toBe('neg');
		now += CALIBRATION_SWEEP_MS;
		expect(smEarly.onFrame(now, now).type).toBe('calibration_failed');
		expect(smEarly.lastMessage).toContain('Weak/one-sided');

		// Full paired cal -> axis mismatch, late response, frame cap, abort, reset
		const sm = createOpticalStateMachine({ ...DEFAULT_OPTICAL_CONFIG, trials: 25, minCounts: 1 }, createSeededRng(5));
		now = runPairedCalibration(sm, 0, 6, 0);
		now += SETTLE_DWELL_MAX_MS + 10;
		sm.onFrame(now, now);

		const axisFail = sm.onPointerDelta(-sm.currentDir * 5, 0, now + 20, now + 20);
		expect(axisFail.type).toBe('trial_rejected');
		expect(axisFail.reason).toBe('axis');
		expect(sm.rejected.axis).toBe(1);

		now += SETTLE_DWELL_MAX_MS + 10;
		sm.onFrame(now, now);
		const lateFail = sm.onPointerDelta(sm.currentDir * 5, 0, now + OUTLIER_MAX_MS + 5, now + 20);
		expect(lateFail.type).toBe('trial_rejected');
		expect(lateFail.reason).toBe('timeout');

		// STIMULUS_MAX_FRAMES caps frames even at ultra-high refresh rate (< 220ms elapsed)
		now += SETTLE_DWELL_MAX_MS + 10;
		sm.onFrame(now, now);
		for (let f = 1; f <= STIMULUS_MAX_FRAMES + 10; f++) {
			sm.onFrame(now + f * 0.5, now + f * 0.5);
		}
		expect(sm.stimulusFrames).toBe(STIMULUS_MAX_FRAMES);

		// Abort active run -> ABORTED; stays ABORTED on repeat abort
		expect(sm.abort('User stopped').type).toBe('aborted');
		expect(sm.state).toBe('ABORTED');
		expect(sm.lastMessage).toBe('User stopped');
		expect(sm.abort('Again').type).toBe('aborted');
		expect(sm.state).toBe('ABORTED');

		// Reset restores clean IDLE state
		sm.reset();
		expect(sm.state).toBe('IDLE');
		expect(sm.samples).toHaveLength(0);
		expect(sm.rejected.total).toBe(0);
		expect(sm.abort('Idle abort').type).toBe('none');
	});
});
