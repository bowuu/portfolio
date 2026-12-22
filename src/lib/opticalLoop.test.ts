import { describe, expect, it } from 'vitest';
import {
	ARM_DELAY_MS,
	CALIBRATION_TIMEOUT_MS,
	DEFAULT_OPTICAL_CONFIG,
	OUTLIER_MAX_MS,
	OUTLIER_MIN_MS,
	SETTLE_DWELL_MAX_MS,
	SETTLE_DWELL_MIN_MS,
	SETTLE_QUIET_MS,
	SETTLE_TIMEOUT_MS,
	STIMULUS_MAX_FRAMES,
	checkAndUpdateAxis,
	computeDeltaMs,
	computeHistogramBins,
	computeOpticalStats,
	createAxisTracker,
	createOpticalStateMachine,
	createSeededRng,
	formatSignedDelta,
	generateNonAdjacentNoiseRgba,
	getAxisAngleDeg,
	getDirectionConsistencyPct,
	resolveEventTimestamp,
	sampleRefreshRateHz,
} from './opticalLoop';

describe('opticalLoop noise generator', () => {
	it('produces tileable 4-connected non-adjacent binary noise with healthy density', () => {
		const buf = generateNonAdjacentNoiseRgba(64, 64, 1, 'white', 12345);
		expect(buf.width).toBe(64);
		expect(buf.height).toBe(64);
		expect(buf.rgba.length).toBe(64 * 64 * 4);
		expect(buf.density).toBeGreaterThan(0.28);
		expect(buf.density).toBeLessThan(0.45);

		// Verify zero cardinal adjacencies including toroidal wrap edges
		for (let y = 0; y < buf.rows; y++) {
			for (let x = 0; x < buf.cols; x++) {
				if (buf.grid[y * buf.cols + x] === 1) {
					const right = (x + 1) % buf.cols;
					const down = (y + 1) % buf.rows;
					expect(buf.grid[y * buf.cols + right]).toBe(0);
					expect(buf.grid[down * buf.cols + x]).toBe(0);
				}
			}
		}

		// Verify non-checkerboard aperiodicity (at least one pair of adjacent zeros exists)
		let adjacentZeroPairs = 0;
		for (let i = 0; i < buf.grid.length - 1; i++) {
			if (buf.grid[i] === 0 && buf.grid[i + 1] === 0) adjacentZeroPairs++;
		}
		expect(adjacentZeroPairs).toBeGreaterThan(50);
	});

	it('scales pitch blocks cleanly and respects RGB color channel options', () => {
		const rgBuf = generateNonAdjacentNoiseRgba(16, 16, 2, 'rg', 7);
		expect(rgBuf.width).toBe(32);
		expect(rgBuf.height).toBe(32);

		const redBuf = generateNonAdjacentNoiseRgba(16, 16, 3, 'red', 7);
		expect(redBuf.width).toBe(48);
		expect(redBuf.height).toBe(48);

		let foundRg = false;
		let foundRed = false;
		for (let i = 0; i < rgBuf.rgba.length; i += 4) {
			const [r, g, b, a] = [rgBuf.rgba[i], rgBuf.rgba[i + 1], rgBuf.rgba[i + 2], rgBuf.rgba[i + 3]];
			expect(a).toBe(255);
			expect(b).toBe(0);
			if (r === 255 && g === 255) foundRg = true;
		}
		for (let i = 0; i < redBuf.rgba.length; i += 4) {
			const [r, g, b, a] = [redBuf.rgba[i], redBuf.rgba[i + 1], redBuf.rgba[i + 2], redBuf.rgba[i + 3]];
			expect(a).toBe(255);
			expect(g).toBe(0);
			expect(b).toBe(0);
			if (r === 255) foundRed = true;
		}
		expect(foundRg).toBe(true);
		expect(foundRed).toBe(true);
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

	it('validates event.timeStamp clock domain alignment and refresh rate estimator', () => {
		expect(resolveEventTimestamp(1002.4, 1005.1)).toEqual({ timestamp: 1002.4, synced: true });
		expect(resolveEventTimestamp(1766368721000, 1005.1)).toEqual({ timestamp: 1005.1, synced: false });
		expect(resolveEventTimestamp(0, 1005.1)).toEqual({ timestamp: 1005.1, synced: false });

		expect(sampleRefreshRateHz([6.94, 6.95, 6.94])).toBeNull();
		const hz144 = sampleRefreshRateHz(new Array(20).fill(1000 / 144));
		expect(hz144).toBeCloseTo(144, 1);
	});
});

describe('opticalLoop axis consistency tracker', () => {
	it('locks arbitrary mounting angles (90 deg rotated) and rejects opposite drift', () => {
		const tracker = createAxisTracker();
		// Sensor mounted sideways: +X stimulus produces +Y HID counts, -X produces -Y
		expect(checkAndUpdateAxis(tracker, 0, 3, 1).consistent).toBe(true);
		expect(checkAndUpdateAxis(tracker, 0, -2, -1).consistent).toBe(true);
		expect(checkAndUpdateAxis(tracker, 0, 4, 1).consistent).toBe(true);
		expect(getAxisAngleDeg(tracker)).toBeCloseTo(90, 1);

		// Opposite-direction drift on +1 trial should be rejected
		expect(checkAndUpdateAxis(tracker, 0, -3, 1).consistent).toBe(false);
		expect(getDirectionConsistencyPct(tracker)).toBeCloseTo(50, 1);
	});
});

describe('opticalLoop state machine', () => {
	it('runs arm delay, calibration, randomized dwell, alternating trials, and completes cleanly', () => {
		const sm = createOpticalStateMachine(
			{ ...DEFAULT_OPTICAL_CONFIG, trials: 25, stepSpeed: 2, minCounts: 1 },
			createSeededRng(42)
		);
		let now = 1000;
		sm.arm(now);
		expect(sm.state).toBe('ARM_DELAY');

		// Before 1.5s expires -> stays armed
		now += 500;
		expect(sm.onFrame(now, now).type).toBe('none');
		expect(sm.state).toBe('ARM_DELAY');

		// Finish 1.5s arm delay
		now += ARM_DELAY_MS;
		expect(sm.onFrame(now, now).type).toBe('arm_complete');
		expect(sm.state).toBe('CALIBRATING');

		// Calibration pulse moves and accepts sensor response
		now += 8;
		expect(sm.onFrame(now, now).type).toBe('none');
		expect(sm.shouldDrawStimulus).toBe(true);
		sm.onPointerDelta(2, 0, now + 1, now + 1);
		expect(sm.calibrationSeenCounts).toBe(true);

		now += 8;
		expect(sm.onFrame(now, now).type).toBe('calibration_ok');
		expect(sm.state).toBe('SETTLE_GATE');
		expect(sm.settleDwellTargetMs).toBeGreaterThanOrEqual(SETTLE_DWELL_MIN_MS);
		expect(sm.settleDwellTargetMs).toBeLessThanOrEqual(SETTLE_DWELL_MAX_MS);

		// Complete all 25 alternating trials
		let prevDir: number | null = null;
		for (let i = 0; i < 25; i++) {
			now += SETTLE_DWELL_MAX_MS + SETTLE_QUIET_MS + 10;
			const startEvt = sm.onFrame(now, now);
			expect(startEvt.type).toBe('settle_ready');
			expect(sm.state).toBe('STIMULUS_ACTIVE');
			if (prevDir !== null) {
				expect(sm.currentDir).toBe(-prevDir);
			}
			prevDir = sm.currentDir;

			const latencyMs = 24 + (i % 5);
			const resp = sm.onPointerDelta(sm.currentDir * 2, 0, now + latencyMs, now + latencyMs);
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

	it('pauses with diagnostic message if calibration receives zero counts within 600ms', () => {
		const sm = createOpticalStateMachine(DEFAULT_OPTICAL_CONFIG, createSeededRng(1));
		sm.arm(0);
		sm.onFrame(ARM_DELAY_MS, ARM_DELAY_MS);
		expect(sm.state).toBe('CALIBRATING');
		const fail = sm.onFrame(ARM_DELAY_MS + CALIBRATION_TIMEOUT_MS, ARM_DELAY_MS + CALIBRATION_TIMEOUT_MS);
		expect(fail.type).toBe('calibration_failed');
		expect(sm.state).toBe('DIAGNOSTIC_PAUSE');
		expect(sm.lastMessage).toContain('Pitch to 2px/3px');
	});

	it('enforces settle quiet gate reset on drift and pauses after 3s timeout', () => {
		const sm = createOpticalStateMachine(DEFAULT_OPTICAL_CONFIG, createSeededRng(2));
		let now = 0;
		sm.arm(now);
		now += ARM_DELAY_MS;
		sm.onFrame(now, now);
		now += 10;
		sm.onFrame(now, now);
		sm.onPointerDelta(2, 0, now, now);
		now += 10;
		sm.onFrame(now, now);
		expect(sm.state).toBe('SETTLE_GATE');

		// Motion near dwell boundary resets quiet timer
		now += SETTLE_DWELL_MAX_MS;
		sm.onPointerDelta(1, 0, now, now);
		expect(sm.onFrame(now + 40, now + 40).type).toBe('none');
		expect(sm.state).toBe('SETTLE_GATE');

		// Continuous slight hand drift every 60ms prevents reaching 120ms quiet hold -> pauses at 3s
		let timeoutEvt = sm.onFrame(now + 40, now + 40);
		for (let t = 60; t <= SETTLE_TIMEOUT_MS + 60; t += 60) {
			sm.onPointerDelta(1, 0, now + t, now + t);
			timeoutEvt = sm.onFrame(now + t + 10, now + t + 10);
			if (timeoutEvt.type === 'settle_timeout') break;
		}
		expect(timeoutEvt.type).toBe('settle_timeout');
		expect(sm.state).toBe('DIAGNOSTIC_PAUSE');
	});

	it('rejects fast pre-scanout shakes, timeouts, and axis mismatches and supports 2-count filter', () => {
		const sm = createOpticalStateMachine(
			{ ...DEFAULT_OPTICAL_CONFIG, trials: 25, minCounts: 2 },
			createSeededRng(99)
		);
		let now = 0;
		sm.arm(now);
		now += ARM_DELAY_MS;
		sm.onFrame(now, now);
		now += 10;
		sm.onFrame(now, now);
		sm.onPointerDelta(3, 0, now, now);
		now += 10;
		sm.onFrame(now, now);

		// Start trial 1 -> fast pre-scanout shake (< 1.5ms) rejected
		now += SETTLE_DWELL_MAX_MS + 10;
		sm.onFrame(now, now);
		const fastEvt = sm.onPointerDelta(2, 0, now + (OUTLIER_MIN_MS - 0.5), now + 1);
		expect(fastEvt.type).toBe('trial_rejected');
		expect(fastEvt.reason).toBe('fast');
		expect(sm.rejected.fast).toBe(1);

		// Next trial -> 2-count filter cancels +1/-1 jitter then accepts on cumulative >= 2
		now += SETTLE_DWELL_MAX_MS + 10;
		sm.onFrame(now, now);
		const jitterA = sm.onPointerDelta(sm.currentDir * 1, 0, now + 18, now + 18);
		expect(jitterA.type).toBe('none');
		const jitterB = sm.onPointerDelta(-sm.currentDir * 1, 0, now + 19, now + 19);
		expect(jitterB.type).toBe('none');
		const firstCount = sm.onPointerDelta(sm.currentDir * 1, 0, now + 20, now + 20);
		expect(firstCount.type).toBe('none');
		const secondCount = sm.onPointerDelta(sm.currentDir * 1, 0, now + 21, now + 21);
		expect(secondCount.type).toBe('trial_accepted');
		expect(secondCount.sampleMs).toBeCloseTo(21, 5);

		// Next trial -> cap frames at STIMULUS_MAX_FRAMES and reject on > 250ms timeout
		now += SETTLE_DWELL_MAX_MS + 10;
		sm.onFrame(now, now);
		for (let f = 1; f <= STIMULUS_MAX_FRAMES + 5; f++) {
			sm.onFrame(now + f * 5, now + f * 5);
		}
		expect(sm.stimulusFrames).toBe(STIMULUS_MAX_FRAMES);
		const timeoutEvt = sm.onFrame(now + OUTLIER_MAX_MS + 1, now + OUTLIER_MAX_MS + 1);
		expect(timeoutEvt.type).toBe('trial_rejected');
		expect(timeoutEvt.reason).toBe('timeout');
		expect(sm.rejected.timeout).toBe(1);

		// Abort transitions cleanly
		const abortEvt = sm.abort('Esc pressed');
		expect(abortEvt.type).toBe('aborted');
		expect(sm.state).toBe('ABORTED');
	});
});
