// src/lib/opticalLoop.ts
// Pure, zero-dependency optical display-to-sensor loop latency engine.
// Inspired by Casiez et al. (UIST 2015), "Looking through the Eye of the Mouse".

export type OpticalPitch = 1 | 2 | 3;
export type OpticalStepSpeed = 1 | 2 | 4;
export type OpticalColorChannel = 'white' | 'rg' | 'red';
export type OpticalTrialCount = 25 | 50 | 100;
export type OpticalCountThreshold = 1 | 2;

export type OpticalRejectReason = 'fast' | 'timeout' | 'axis';

export type OpticalState =
	| 'IDLE'
	| 'ARM_DELAY'
	| 'CALIBRATING'
	| 'SETTLE_GATE'
	| 'STIMULUS_ACTIVE'
	| 'DIAGNOSTIC_PAUSE'
	| 'COMPLETE'
	| 'ABORTED';

export interface OpticalConfig {
	trials: OpticalTrialCount;
	pitch: OpticalPitch;
	stepSpeed: OpticalStepSpeed;
	channel: OpticalColorChannel;
	minCounts: OpticalCountThreshold;
	label: string;
}

export interface OpticalRejectCounts {
	fast: number;
	timeout: number;
	axis: number;
	total: number;
}

export interface OpticalStats {
	count: number;
	min: number;
	max: number;
	mean: number;
	median: number;
	p5: number;
	p25: number;
	p75: number;
	p95: number;
	iqr: number;
	stdDev: number;
}

export interface OpticalRunSnapshot {
	id: number;
	label: string;
	config: OpticalConfig;
	samples: number[];
	rejected: OpticalRejectCounts;
	stats: OpticalStats;
	measuredHz: number | null;
	captureMode: 'raw' | 'coalesced';
	clockSynced: boolean;
	crossOriginIsolated: boolean;
	axisAngleDeg: number | null;
	directionConsistencyPct: number | null;
	completedAtMs: number;
	aborted: boolean;
}

export interface NoisePatternBuffer {
	width: number;
	height: number;
	cols: number;
	rows: number;
	pitch: OpticalPitch;
	density: number;
	grid: Uint8Array;
	rgba: Uint8ClampedArray;
}

export interface AxisTracker {
	hasAxis: boolean;
	refX: number;
	refY: number;
	samples: number;
	matched: number;
	checked: number;
}

export interface HistogramBin {
	x0: number;
	x1: number;
	primaryCount: number;
	baselineCount: number;
}

export interface HistogramData {
	bins: HistogramBin[];
	minMs: number;
	maxMs: number;
	binWidth: number;
	maxCount: number;
}

export const DEFAULT_OPTICAL_CONFIG: OpticalConfig = {
	trials: 50,
	pitch: 1,
	stepSpeed: 2,
	channel: 'white',
	minCounts: 1,
	label: '',
};

export const ARM_DELAY_MS = 1500;
export const CALIBRATION_MAX_FRAMES = 20;
export const CALIBRATION_TIMEOUT_MS = 600;
export const SETTLE_DWELL_MIN_MS = 280;
export const SETTLE_DWELL_MAX_MS = 520;
export const SETTLE_QUIET_MS = 120;
export const SETTLE_TIMEOUT_MS = 3000;
export const STIMULUS_MAX_FRAMES = 20;
export const OUTLIER_MIN_MS = 1.5;
export const OUTLIER_MAX_MS = 250;
export const AXIS_MISMATCH_COS_THRESHOLD = -0.25;

/** Deterministic Mulberry32 PRNG for reproducible tile generation and testing. */
export function createSeededRng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function getChannelRgb(channel: OpticalColorChannel): [number, number, number] {
	switch (channel) {
		case 'red':
			return [255, 0, 0];
		case 'rg':
			return [255, 255, 0];
		case 'white':
		default:
			return [255, 255, 255];
	}
}

/**
 * Generates a tileable toroidal non-adjacent binary noise pattern.
 * Uses a shuffled greedy maximal 4-connected independent set so no two lit
 * cells share a cardinal edge (including across wrap boundaries), maximizing
 * high-frequency optical flow gradients without periodic checkerboard aliasing.
 */
export function generateNonAdjacentNoiseRgba(
	cols: number,
	rows: number,
	pitch: OpticalPitch,
	channel: OpticalColorChannel,
	seed = 0xb20b2026
): NoisePatternBuffer {
	const safeCols = Math.max(8, Math.floor(cols));
	const safeRows = Math.max(8, Math.floor(rows));
	const totalCells = safeCols * safeRows;
	const grid = new Uint8Array(totalCells);
	const order = new Uint32Array(totalCells);

	for (let i = 0; i < totalCells; i++) {
		order[i] = i;
	}

	const rng = createSeededRng(seed);
	for (let i = totalCells - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		const tmp = order[i];
		order[i] = order[j];
		order[j] = tmp;
	}

	let litCount = 0;
	for (let k = 0; k < totalCells; k++) {
		const idx = order[k];
		const y = Math.floor(idx / safeCols);
		const x = idx - y * safeCols;

		const left = x === 0 ? safeCols - 1 : x - 1;
		const right = x === safeCols - 1 ? 0 : x + 1;
		const up = y === 0 ? safeRows - 1 : y - 1;
		const down = y === safeRows - 1 ? 0 : y + 1;

		if (
			grid[y * safeCols + left] === 0 &&
			grid[y * safeCols + right] === 0 &&
			grid[up * safeCols + x] === 0 &&
			grid[down * safeCols + x] === 0
		) {
			grid[idx] = 1;
			litCount++;
		}
	}

	const width = safeCols * pitch;
	const height = safeRows * pitch;
	const rgba = new Uint8ClampedArray(width * height * 4);
	const [cr, cg, cb] = getChannelRgb(channel);

	// Default alpha channel to 255 for opaque black background, paint lit cells
	for (let i = 3; i < rgba.length; i += 4) {
		rgba[i] = 255;
	}

	for (let cy = 0; cy < safeRows; cy++) {
		const baseY = cy * pitch;
		const rowOffset = cy * safeCols;
		for (let cx = 0; cx < safeCols; cx++) {
			if (grid[rowOffset + cx] === 0) continue;
			const baseX = cx * pitch;
			for (let py = 0; py < pitch; py++) {
				const dstRow = (baseY + py) * width;
				for (let px = 0; px < pitch; px++) {
					const dstIdx = (dstRow + baseX + px) * 4;
					rgba[dstIdx] = cr;
					rgba[dstIdx + 1] = cg;
					rgba[dstIdx + 2] = cb;
				}
			}
		}
	}

	return {
		width,
		height,
		cols: safeCols,
		rows: safeRows,
		pitch,
		density: litCount / totalCells,
		grid,
		rgba,
	};
}

/** Linear-interpolated quantile (R-7 / PERCENTILE.INC) on a pre-sorted non-empty array. */
function quantileSorted(sorted: number[], p: number): number {
	if (sorted.length === 0) return 0;
	if (sorted.length === 1) return sorted[0];
	const clamped = Math.max(0, Math.min(1, p));
	const idx = clamped * (sorted.length - 1);
	const lo = Math.floor(idx);
	const hi = Math.ceil(idx);
	if (lo === hi) return sorted[lo];
	const frac = idx - lo;
	return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

export function computeOpticalStats(samples: readonly number[]): OpticalStats | null {
	const valid = samples.filter((v) => Number.isFinite(v) && v >= 0);
	if (valid.length === 0) return null;

	const sorted = [...valid].sort((a, b) => a - b);
	const count = sorted.length;
	const min = sorted[0];
	const max = sorted[count - 1];
	const sum = sorted.reduce((acc, v) => acc + v, 0);
	const mean = sum / count;
	const p5 = quantileSorted(sorted, 0.05);
	const p25 = quantileSorted(sorted, 0.25);
	const median = quantileSorted(sorted, 0.5);
	const p75 = quantileSorted(sorted, 0.75);
	const p95 = quantileSorted(sorted, 0.95);
	const iqr = p75 - p25;

	let stdDev = 0;
	if (count >= 2) {
		const sqSum = sorted.reduce((acc, v) => {
			const d = v - mean;
			return acc + d * d;
		}, 0);
		stdDev = Math.sqrt(sqSum / (count - 1));
	}

	return { count, min, max, mean, median, p5, p25, p75, p95, iqr, stdDev };
}

export function computeDeltaMs(current: OpticalStats | null, baseline: OpticalStats | null): number | null {
	if (!current || !baseline) return null;
	return current.median - baseline.median;
}

export function formatSignedDelta(deltaMs: number): string {
	if (!Number.isFinite(deltaMs)) return '-- ms';
	if (Math.abs(deltaMs) < 0.05) return 'Δ 0.0 ms';
	const sign = deltaMs > 0 ? '+' : '-';
	return `Δ ${sign}${Math.abs(deltaMs).toFixed(1)} ms`;
}

/**
 * Computes neat shared-axis histogram bins for both active/current samples and
 * an optional pinned Run A baseline overlay.
 */
export function computeHistogramBins(
	primarySamples: readonly number[],
	baselineSamples: readonly number[] = [],
	targetBinCount = 18
): HistogramData | null {
	const all = [...primarySamples, ...baselineSamples].filter((v) => Number.isFinite(v) && v >= 0);
	if (all.length === 0) return null;

	const rawMin = Math.min(...all);
	const rawMax = Math.max(...all);
	const span = Math.max(4, rawMax - rawMin);

	const candidates = [0.5, 1, 2, 2.5, 4, 5, 10, 20, 25];
	const roughWidth = span / Math.max(6, targetBinCount);
	let binWidth = candidates[candidates.length - 1];
	for (const c of candidates) {
		if (c >= roughWidth) {
			binWidth = c;
			break;
		}
	}

	// Add modest padding on both sides for readable framing
	const minMs = Math.max(0, Math.floor((rawMin - binWidth * 0.5) / binWidth) * binWidth);
	let maxMs = Math.ceil((rawMax + binWidth * 0.5) / binWidth) * binWidth;
	if (maxMs - minMs < binWidth * 6) {
		maxMs = minMs + binWidth * 6;
	}

	const numBins = Math.max(1, Math.min(36, Math.round((maxMs - minMs) / binWidth)));
	const actualMax = minMs + numBins * binWidth;
	const bins: HistogramBin[] = [];
	for (let i = 0; i < numBins; i++) {
		bins.push({
			x0: minMs + i * binWidth,
			x1: minMs + (i + 1) * binWidth,
			primaryCount: 0,
			baselineCount: 0,
		});
	}

	const assign = (value: number, field: 'primaryCount' | 'baselineCount') => {
		if (!Number.isFinite(value) || value < 0) return;
		const idx = Math.max(0, Math.min(numBins - 1, Math.floor((value - minMs) / binWidth)));
		bins[idx][field]++;
	};

	for (const v of primarySamples) assign(v, 'primaryCount');
	for (const v of baselineSamples) assign(v, 'baselineCount');

	let maxCount = 0;
	for (const b of bins) {
		if (b.primaryCount > maxCount) maxCount = b.primaryCount;
		if (b.baselineCount > maxCount) maxCount = b.baselineCount;
	}

	return { bins, minMs, maxMs: actualMax, binWidth, maxCount };
}

/**
 * Verifies whether PointerEvent.timeStamp shares the DOMHighResTimeStamp origin
 * with performance.now(), rejecting epoch-based or zero timestamps safely.
 */
export function resolveEventTimestamp(
	eventTimeStamp: number,
	perfNow: number
): { timestamp: number; synced: boolean } {
	if (
		Number.isFinite(eventTimeStamp) &&
		eventTimeStamp > 0 &&
		Math.abs(eventTimeStamp - perfNow) < 5000
	) {
		return { timestamp: eventTimeStamp, synced: true };
	}
	return { timestamp: perfNow, synced: false };
}

/** Median-based refresh rate estimator from rAF timestamp deltas (ms). */
export function sampleRefreshRateHz(frameDeltasMs: readonly number[]): number | null {
	const valid = frameDeltasMs.filter((d) => Number.isFinite(d) && d >= 2 && d <= 100);
	if (valid.length < 8) return null;
	const sorted = [...valid].sort((a, b) => a - b);
	const medianDelta = quantileSorted(sorted, 0.5);
	if (medianDelta <= 0) return null;
	const hz = 1000 / medianDelta;
	return hz >= 20 && hz <= 1000 ? hz : null;
}

export function createAxisTracker(): AxisTracker {
	return {
		hasAxis: false,
		refX: 0,
		refY: 0,
		samples: 0,
		matched: 0,
		checked: 0,
	};
}

/**
 * Checks directional consistency invariant to arbitrary sensor mounting rotation
 * (0°, 90°, 180°, 270°, or tilted) across alternating Left/Right trials.
 */
export function checkAndUpdateAxis(
	tracker: AxisTracker,
	dx: number,
	dy: number,
	dir: 1 | -1
): { consistent: boolean; cosSim: number | null; mag: number } {
	const mag = Math.hypot(dx, dy);
	if (mag <= 0) {
		return { consistent: false, cosSim: null, mag: 0 };
	}

	const ux = (dx / mag) * dir;
	const uy = (dy / mag) * dir;

	if (!tracker.hasAxis) {
		tracker.hasAxis = true;
		tracker.refX = ux;
		tracker.refY = uy;
		tracker.samples = 1;
		return { consistent: true, cosSim: 1, mag };
	}

	const cosSim = ux * tracker.refX + uy * tracker.refY;
	// Only strictly enforce rejection after >= 2 samples lock the sensor axis
	const enforce = tracker.samples >= 2;
	if (enforce) {
		tracker.checked++;
	}

	if (enforce && cosSim < AXIS_MISMATCH_COS_THRESHOLD) {
		return { consistent: false, cosSim, mag };
	}

	if (enforce) {
		tracker.matched++;
	}

	// Exponential moving average tracks sensor angle smoothly without locking onto first quantized 1-count step
	const alpha = tracker.samples < 4 ? 0.5 : 0.2;
	const nx = tracker.refX * (1 - alpha) + ux * alpha;
	const ny = tracker.refY * (1 - alpha) + uy * alpha;
	const norm = Math.hypot(nx, ny);
	if (norm > 1e-6) {
		tracker.refX = nx / norm;
		tracker.refY = ny / norm;
	}
	tracker.samples++;

	return { consistent: true, cosSim, mag };
}

export function getAxisAngleDeg(tracker: AxisTracker): number | null {
	if (!tracker.hasAxis || tracker.samples < 2) return null;
	const deg = (Math.atan2(tracker.refY, tracker.refX) * 180) / Math.PI;
	return ((deg % 360) + 360) % 360;
}

export function getDirectionConsistencyPct(tracker: AxisTracker): number | null {
	if (tracker.checked === 0) return null;
	return (tracker.matched / tracker.checked) * 100;
}

export interface StateMachineEvent {
	type:
		| 'none'
		| 'arm_complete'
		| 'calibration_ok'
		| 'calibration_failed'
		| 'settle_ready'
		| 'settle_timeout'
		| 'trial_accepted'
		| 'trial_rejected'
		| 'complete'
		| 'aborted';
	reason?: OpticalRejectReason;
	sampleMs?: number;
	message?: string;
}

export interface OpticalStateMachine {
	readonly state: OpticalState;
	readonly trialIndex: number; // 0-based count of accepted samples
	readonly targetTrials: number;
	readonly currentDir: 1 | -1;
	readonly stimulusFrames: number;
	readonly offsetX: number;
	readonly offsetY: number;
	readonly samples: readonly number[];
	readonly rejected: Readonly<OpticalRejectCounts>;
	readonly retriesUsed: number;
	readonly maxRetries: number;
	readonly t0Now: number;
	readonly t0Raf: number;
	readonly armRemainingMs: number;
	readonly settleDwellTargetMs: number;
	readonly quietElapsedMs: number;
	readonly calibrationElapsedMs: number;
	readonly calibrationSeenCounts: boolean;
	readonly axisTracker: AxisTracker;
	readonly lastSampleMs: number | null;
	readonly lastMessage: string;
	readonly shouldDrawStimulus: boolean;

	arm(now: number): void;
	onFrame(rafTimestamp: number, now: number): StateMachineEvent;
	onPointerDelta(dx: number, dy: number, eventTs: number, perfNow: number): StateMachineEvent;
	abort(message?: string): StateMachineEvent;
	reset(): void;
}

/**
 * Pure deterministic step-response state machine for Optical Loop benchmarking.
 * Decoupled from DOM, Pointer Lock, and requestAnimationFrame so every physics
 * gate, dwell jitter, orientation check, and outlier rule is unit-tested.
 */
export function createOpticalStateMachine(
	config: OpticalConfig,
	rng: () => number = Math.random
): OpticalStateMachine {
	const targetTrials = config.trials;
	const maxRetries = Math.max(15, Math.ceil(targetTrials * 0.6));
	const stepSpeed = config.stepSpeed;
	const minCounts = config.minCounts;

	let state: OpticalState = 'IDLE';
	let samples: number[] = [];
	let rejected: OpticalRejectCounts = { fast: 0, timeout: 0, axis: 0, total: 0 };
	let retriesUsed = 0;
	let currentDir: 1 | -1 = 1;
	let nextTrialFlip = 0;
	let stimulusFrames = 0;
	let offsetX = 0;
	let offsetY = 0;
	let armStartMs = 0;
	let armRemainingMs = ARM_DELAY_MS;

	let calibrationStartMs = 0;
	let calibrationFrames = 0;
	let calibrationSeenCounts = false;
	let calibrationElapsedMs = 0;

	let settleStartMs = 0;
	let settleDwellTargetMs = SETTLE_DWELL_MIN_MS;
	let lastMotionMs = 0;
	let quietElapsedMs = 0;

	let t0Now = 0;
	let t0Raf = 0;
	let stimCumDx = 0;
	let stimCumDy = 0;
	let stimulusMoving = false;
	let shouldDrawStimulus = false;

	let axisTracker = createAxisTracker();
	let lastSampleMs: number | null = null;
	let lastMessage = '';

	function enterSettleGate(now: number) {
		state = 'SETTLE_GATE';
		settleStartMs = now;
		lastMotionMs = now;
		quietElapsedMs = 0;
		settleDwellTargetMs =
			SETTLE_DWELL_MIN_MS + rng() * (SETTLE_DWELL_MAX_MS - SETTLE_DWELL_MIN_MS);
		stimulusFrames = 0;
		stimCumDx = 0;
		stimCumDy = 0;
		stimulusMoving = false;
		shouldDrawStimulus = false;
	}

	function recordRejection(reason: OpticalRejectReason, now: number, message: string): StateMachineEvent {
		rejected[reason]++;
		rejected.total++;
		retriesUsed++;
		stimulusMoving = false;
		shouldDrawStimulus = false;
		lastMessage = message;

		if (retriesUsed >= maxRetries) {
			state = 'COMPLETE';
			lastMessage = `Finished with ${samples.length}/${targetTrials} valid trials (retry cap reached).`;
			return { type: 'complete', reason, message: lastMessage };
		}

		// Alternate direction even on retry to keep offset centered and hand drift balanced
		nextTrialFlip++;
		enterSettleGate(now);
		return { type: 'trial_rejected', reason, message };
	}

	return {
		get state() { return state; },
		get trialIndex() { return samples.length; },
		get targetTrials() { return targetTrials; },
		get currentDir() { return currentDir; },
		get stimulusFrames() { return stimulusFrames; },
		get offsetX() { return offsetX; },
		get offsetY() { return offsetY; },
		get samples() { return samples; },
		get rejected() { return rejected; },
		get retriesUsed() { return retriesUsed; },
		get maxRetries() { return maxRetries; },
		get t0Now() { return t0Now; },
		get t0Raf() { return t0Raf; },
		get armRemainingMs() { return armRemainingMs; },
		get settleDwellTargetMs() { return settleDwellTargetMs; },
		get quietElapsedMs() { return quietElapsedMs; },
		get calibrationElapsedMs() { return calibrationElapsedMs; },
		get calibrationSeenCounts() { return calibrationSeenCounts; },
		get axisTracker() { return axisTracker; },
		get lastSampleMs() { return lastSampleMs; },
		get lastMessage() { return lastMessage; },
		get shouldDrawStimulus() { return shouldDrawStimulus; },

		arm(now: number) {
			samples = [];
			rejected = { fast: 0, timeout: 0, axis: 0, total: 0 };
			retriesUsed = 0;
			nextTrialFlip = 0;
			currentDir = 1;
			stimulusFrames = 0;
			calibrationFrames = 0;
			calibrationSeenCounts = false;
			calibrationElapsedMs = 0;
			armStartMs = now;
			armRemainingMs = ARM_DELAY_MS;
			t0Now = 0;
			t0Raf = 0;
			stimCumDx = 0;
			stimCumDy = 0;
			stimulusMoving = false;
			shouldDrawStimulus = false;
			axisTracker = createAxisTracker();
			lastSampleMs = null;
			lastMessage = 'Hold mouse flat and lightly still...';
			state = 'ARM_DELAY';
		},

		onFrame(rafTimestamp: number, now: number): StateMachineEvent {
			shouldDrawStimulus = false;

			if (state === 'ARM_DELAY') {
				armRemainingMs = Math.max(0, ARM_DELAY_MS - (now - armStartMs));
				if (armRemainingMs <= 0) {
					state = 'CALIBRATING';
					calibrationStartMs = now;
					calibrationFrames = 0;
					calibrationSeenCounts = false;
					calibrationElapsedMs = 0;
					lastMessage = 'Checking optical sensor lock...';
					return { type: 'arm_complete' };
				}
				return { type: 'none' };
			}

			if (state === 'CALIBRATING') {
				calibrationElapsedMs = now - calibrationStartMs;
				if (calibrationSeenCounts) {
					// Lock sensor axis strictly from clean alternating step trials (avoiding placement vibration during calibration)
					axisTracker = createAxisTracker();
					enterSettleGate(now);
					lastMessage = 'Optical tracking confirmed. Starting trials...';
					return { type: 'calibration_ok' };
				}
				if (calibrationElapsedMs >= CALIBRATION_TIMEOUT_MS) {
					state = 'DIAGNOSTIC_PAUSE';
					lastMessage =
						'No optical tracking detected—try switching Pitch to 2px/3px, holding flat against the target, or taping over the mouse IR LED on glossy panels.';
					return { type: 'calibration_failed', message: lastMessage };
				}
				if (calibrationFrames < CALIBRATION_MAX_FRAMES) {
					// First 10 frames horizontal, next 10 frames diagonal to excite any sensor orientation
					const pulseStep = Math.max(2, stepSpeed);
					offsetX += pulseStep;
					if (calibrationFrames >= 10) {
						offsetY += pulseStep;
					}
					calibrationFrames++;
					shouldDrawStimulus = true;
				}
				return { type: 'none' };
			}

			if (state === 'SETTLE_GATE') {
				const totalElapsed = now - settleStartMs;
				quietElapsedMs = now - lastMotionMs;
				if (totalElapsed >= SETTLE_TIMEOUT_MS) {
					state = 'DIAGNOSTIC_PAUSE';
					lastMessage =
						'Hand drift or ambient sensor noise prevented a steady settle gate (3 s). Hold lightly still or enable 2-Count Noise Guard.';
					return { type: 'settle_timeout', message: lastMessage };
				}
				if (totalElapsed >= settleDwellTargetMs && quietElapsedMs >= SETTLE_QUIET_MS) {
					// Fire step stimulus immediately in this rAF callback
					currentDir = nextTrialFlip % 2 === 0 ? 1 : -1;
					offsetX += currentDir * stepSpeed;
					stimulusFrames = 1;
					stimulusMoving = true;
					shouldDrawStimulus = true;
					stimCumDx = 0;
					stimCumDy = 0;
					t0Raf = rafTimestamp;
					t0Now = now;
					state = 'STIMULUS_ACTIVE';
					return { type: 'settle_ready' };
				}
				return { type: 'none' };
			}

			if (state === 'STIMULUS_ACTIVE') {
				const elapsed = now - t0Now;
				if (elapsed > OUTLIER_MAX_MS) {
					return recordRejection(
						'timeout',
						now,
						`Trial timed out (> ${OUTLIER_MAX_MS} ms). Retrying...`
					);
				}
				if (stimulusMoving && stimulusFrames < STIMULUS_MAX_FRAMES) {
					offsetX += currentDir * stepSpeed;
					stimulusFrames++;
					shouldDrawStimulus = true;
				} else {
					stimulusMoving = false;
				}
				return { type: 'none' };
			}

			return { type: 'none' };
		},

		onPointerDelta(dx: number, dy: number, eventTs: number, perfNow: number): StateMachineEvent {
			const mag = Math.hypot(dx, dy);
			if (mag <= 0) return { type: 'none' };

			if (state === 'CALIBRATING') {
				calibrationSeenCounts = true;
				return { type: 'none' };
			}

			if (state === 'SETTLE_GATE') {
				// Any raw movement resets the quiet-hold requirement
				lastMotionMs = perfNow;
				quietElapsedMs = 0;
				return { type: 'none' };
			}

			if (state === 'STIMULUS_ACTIVE') {
				const loopMs = eventTs - t0Now;

				// Check pre-scanout micro-shake before accumulating
				if (loopMs < OUTLIER_MIN_MS) {
					return recordRejection(
						'fast',
						perfNow,
						`Rejected pre-scanout micro-shake (${loopMs.toFixed(1)} ms < ${OUTLIER_MIN_MS} ms).`
					);
				}

				if (loopMs > OUTLIER_MAX_MS) {
					return recordRejection(
						'timeout',
						perfNow,
						`Rejected late response (${loopMs.toFixed(1)} ms > ${OUTLIER_MAX_MS} ms).`
					);
				}

				stimCumDx += dx;
				stimCumDy += dy;
				const cumMag = Math.hypot(stimCumDx, stimCumDy);

				if (minCounts === 2 && cumMag < 2) {
					return { type: 'none' };
				}

				const axisCheck = checkAndUpdateAxis(axisTracker, stimCumDx, stimCumDy, currentDir);
				if (!axisCheck.consistent) {
					return recordRejection(
						'axis',
						perfNow,
						'Rejected off-axis hand drift (direction mismatch). Retrying...'
					);
				}

				// Valid sample accepted — stop stimulus motion immediately
				stimulusMoving = false;
				shouldDrawStimulus = false;
				samples.push(loopMs);
				lastSampleMs = loopMs;
				lastMessage = `Trial ${samples.length}/${targetTrials}: ${loopMs.toFixed(1)} ms`;

				if (samples.length >= targetTrials) {
					state = 'COMPLETE';
					lastMessage = `Completed ${samples.length} valid trials.`;
					return { type: 'complete', sampleMs: loopMs, message: lastMessage };
				}

				nextTrialFlip++;
				enterSettleGate(perfNow);
				return { type: 'trial_accepted', sampleMs: loopMs, message: lastMessage };
			}

			return { type: 'none' };
		},

		abort(message = 'Run aborted.'): StateMachineEvent {
			if (state === 'IDLE' || state === 'COMPLETE') {
				return { type: 'none' };
			}
			stimulusMoving = false;
			shouldDrawStimulus = false;
			state = 'ABORTED';
			lastMessage = message;
			return { type: 'aborted', message };
		},

		reset() {
			state = 'IDLE';
			samples = [];
			rejected = { fast: 0, timeout: 0, axis: 0, total: 0 };
			retriesUsed = 0;
			nextTrialFlip = 0;
			currentDir = 1;
			stimulusFrames = 0;
			calibrationFrames = 0;
			calibrationSeenCounts = false;
			calibrationElapsedMs = 0;
			offsetX = 0;
			offsetY = 0;
			armRemainingMs = ARM_DELAY_MS;
			quietElapsedMs = 0;
			t0Now = 0;
			t0Raf = 0;
			stimCumDx = 0;
			stimCumDy = 0;
			stimulusMoving = false;
			shouldDrawStimulus = false;
			axisTracker = createAxisTracker();
			lastSampleMs = null;
			lastMessage = '';
		},
	};
}
