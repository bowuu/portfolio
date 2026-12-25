// src/lib/opticalLoop.ts
// Pure, zero-dependency optical display-to-sensor loop latency engine.
// Uses isotropic 2D binary blocks (Casiez et al. scale) as the universal default,
// plus non-adjacent pixel noise, smoothed 2D speckle, and raised-cosine gratings
// for laser, Darkfield, LED optical, and defocused thick-glass sensors.
// Paired +X/-X calibration uses an adaptive quiescence gap to avoid pipeline leakage.

export type OpticalPattern = 'blocks' | 'speckle' | 'noise' | 'grating';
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
	| 'PARTIAL'
	| 'COMPLETE'
	| 'ABORTED';

export interface OpticalConfig {
	trials: OpticalTrialCount;
	pattern: OpticalPattern;
	pitch: OpticalPitch;
	stepSpeed: OpticalStepSpeed;
	channel: OpticalColorChannel;
	minCounts: OpticalCountThreshold;
	desynchronized: boolean;
	label: string;
}

export interface OpticalRejectCounts {
	fast: number; // Sub-scanout micro-shake packets ignored without aborting trial
	timeout: number;
	axis: number;
	total: number; // Aborted/retried trials (timeout + axis)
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
	clockCoarsened: boolean;
	crossOriginIsolated: boolean;
	axisAngleDeg: number | null;
	directionConsistencyPct: number | null;
	completedAtMs: number;
	aborted: boolean;
	partial: boolean;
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

export interface PatternRgbaBuffer {
	width: number;
	height: number;
	pattern: OpticalPattern;
	pitch: OpticalPitch;
	meanLuminance: number;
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
	pattern: 'blocks',
	pitch: 2,
	stepSpeed: 2,
	channel: 'white',
	minCounts: 2,
	desynchronized: false,
	label: '',
};

export const ARM_DELAY_MS = 1000;
export const CALIBRATION_SWEEP_MS = 280;
export const CALIBRATION_GAP_MS = 100;
export const CALIBRATION_GAP_QUIET_MS = 60;
export const CALIBRATION_GAP_MAX_MS = 280;
export const CALIBRATION_MIN_COUNTS = 2;
export const CALIBRATION_EARLY_COUNTS = 6;
export const CALIBRATION_EARLY_MS = 80;
export const CALIBRATION_ANTIPARALLEL_COS = -0.35;
export const PROBE_STRONG_MIN_COUNTS = 6;
export const PROBE_STRONG_COS = -0.75;
export const SETTLE_DWELL_MIN_MS = 220;
export const SETTLE_DWELL_MAX_MS = 400;
export const SETTLE_QUIET_MS = 90;
export const SETTLE_TIMEOUT_MS = 3000;
export const STIMULUS_MAX_DURATION_MS = 220;
export const STIMULUS_MAX_FRAMES = 180;
export const OUTLIER_MIN_MS = 1.5;
export const OUTLIER_MAX_MS = 250;
export const AXIS_MISMATCH_COS_THRESHOLD = -0.25;

export interface CalibrationDiagnostics {
	posMag: number;
	negMag: number;
	cosSim: number | null;
	score: number;
	passed: boolean;
}

export interface OpticalProbeCandidate {
	id: string;
	pattern: OpticalPattern;
	pitch: OpticalPitch;
	stepSpeed: OpticalStepSpeed;
	channel: OpticalColorChannel;
	label: string;
}

/**
 * Curated compatibility probe order spanning universal 2D blocks, tight-focus
 * 1px non-adjacent noise (legacy laser sensors), smooth 2D speckle, deep-defocus
 * gratings, and red-channel variants for IR/red bandpass-filtered CMOS sensors.
 */
export const OPTICAL_PROBE_CANDIDATES: readonly OpticalProbeCandidate[] = [
	{ id: 'blocks-m-w', pattern: 'blocks', pitch: 2, stepSpeed: 2, channel: 'white', label: 'Blocks · Med · White' },
	{ id: 'blocks-f-w', pattern: 'blocks', pitch: 1, stepSpeed: 1, channel: 'white', label: 'Blocks · Fine · White (1px/f)' },
	{ id: 'noise-f-w', pattern: 'noise', pitch: 1, stepSpeed: 2, channel: 'white', label: 'Noise · Fine · White' },
	{ id: 'blocks-c-w', pattern: 'blocks', pitch: 3, stepSpeed: 2, channel: 'white', label: 'Blocks · Coarse · White' },
	{ id: 'speckle-m-w', pattern: 'speckle', pitch: 2, stepSpeed: 2, channel: 'white', label: 'Speckle · Med · White' },
	{ id: 'grating-m-w', pattern: 'grating', pitch: 2, stepSpeed: 2, channel: 'white', label: 'Grating · Med · White' },
	{ id: 'blocks-m-r', pattern: 'blocks', pitch: 2, stepSpeed: 2, channel: 'red', label: 'Blocks · Med · Red' },
	{ id: 'noise-f-r', pattern: 'noise', pitch: 1, stepSpeed: 2, channel: 'red', label: 'Noise · Fine · Red' },
	{ id: 'blocks-c-r', pattern: 'blocks', pitch: 3, stepSpeed: 2, channel: 'red', label: 'Blocks · Coarse · Red' },
	{ id: 'grating-c-r', pattern: 'grating', pitch: 3, stepSpeed: 2, channel: 'red', label: 'Grating · Coarse · Red' },
];

export function scoreCalibrationPair(
	posDx: number,
	posDy: number,
	negDx: number,
	negDy: number
): CalibrationDiagnostics {
	const posMag = Math.hypot(posDx, posDy);
	const negMag = Math.hypot(negDx, negDy);
	if (posMag < CALIBRATION_MIN_COUNTS || negMag < CALIBRATION_MIN_COUNTS) {
		return { posMag, negMag, cosSim: null, score: 0, passed: false };
	}
	const cosSim = (posDx / posMag) * (negDx / negMag) + (posDy / posMag) * (negDy / negMag);
	const passed = cosSim < CALIBRATION_ANTIPARALLEL_COS;
	const score = passed ? Math.min(posMag, negMag) * -cosSim : 0;
	return { posMag, negMag, cosSim, score, passed };
}

export function isStrongCalibration(diag: CalibrationDiagnostics | null): boolean {
	return Boolean(
		diag &&
		diag.passed &&
		diag.posMag >= PROBE_STRONG_MIN_COUNTS &&
		diag.negMag >= PROBE_STRONG_MIN_COUNTS &&
		diag.cosSim !== null &&
		diag.cosSim <= PROBE_STRONG_COS
	);
}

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

export function getBlockCellPx(pitch: OpticalPitch): number {
	switch (pitch) {
		case 1:
			return 2;
		case 3:
			return 4;
		case 2:
		default:
			return 3;
	}
}

export function getGratingPeriodPx(pitch: OpticalPitch): number {
	switch (pitch) {
		case 1:
			return 10;
		case 3:
			return 24;
		case 2:
		default:
			return 16;
	}
}

export function getSpeckleCellPx(pitch: OpticalPitch): number {
	switch (pitch) {
		case 1:
			return 2;
		case 3:
			return 5;
		case 2:
		default:
			return 3;
	}
}

/**
 * Generates a tileable 50%-duty pseudo-random 2D binary block texture.
 * At default Med (3x3 px), closely matches Casiez et al. (UIST 2015) physical
 * scale (~1 mm sensor FOV), preserving isotropic 2D edges for laser sensors,
 * non-negative autocorrelation at lags 1-2 px, and strong cover-glass defocus contrast.
 */
export function generateBlocksRgba(
	minSize: number,
	pitch: OpticalPitch,
	channel: OpticalColorChannel,
	seed = 0x9e3779b9
): PatternRgbaBuffer {
	const cellPx = getBlockCellPx(pitch);
	const cells = Math.max(32, Math.min(128, Math.ceil(Math.max(128, minSize) / cellPx)));
	const width = cells * cellPx;
	const height = width;
	const rng = createSeededRng(seed);
	const rgba = new Uint8ClampedArray(width * height * 4);
	const [cr, cg, cb] = getChannelRgb(channel);

	let litCells = 0;
	for (let i = 3; i < rgba.length; i += 4) {
		rgba[i] = 255;
	}

	for (let cy = 0; cy < cells; cy++) {
		const baseY = cy * cellPx;
		for (let cx = 0; cx < cells; cx++) {
			if (rng() < 0.5) continue;
			litCells++;
			const baseX = cx * cellPx;
			for (let py = 0; py < cellPx; py++) {
				const dstRow = (baseY + py) * width;
				for (let px = 0; px < cellPx; px++) {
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
		pattern: 'blocks',
		pitch,
		meanLuminance: litCells / (cells * cells),
		rgba,
	};
}

/**
 * Generates a tileable 50%-duty vertical raised-cosine grating with minimal
 * plateau clipping. Retained as a deep-defocus option for thick cover glass.
 */
export function generateGratingRgba(
	minWidth: number,
	minHeight: number,
	pitch: OpticalPitch,
	channel: OpticalColorChannel
): PatternRgbaBuffer {
	const period = getGratingPeriodPx(pitch);
	const tilesX = Math.max(4, Math.ceil(Math.max(128, minWidth) / period));
	const width = tilesX * period;
	const height = Math.max(64, Math.min(320, Math.floor(minHeight)));
	const rgba = new Uint8ClampedArray(width * height * 4);
	const [cr, cg, cb] = getChannelRgb(channel);

	// Precompute 1D luminance profile across one tile row (1.05x keeps plateaus minimal)
	const rowLum = new Uint8Array(width);
	let lumSum = 0;
	for (let x = 0; x < width; x++) {
		const phase = (2 * Math.PI * (x % period)) / period;
		const shaped = Math.max(0, Math.min(1, 0.5 + 0.5 * Math.cos(phase) * 1.05));
		const v = Math.round(shaped * 255);
		rowLum[x] = v;
		lumSum += shaped;
	}

	for (let y = 0; y < height; y++) {
		const rowOffset = y * width * 4;
		for (let x = 0; x < width; x++) {
			const lum = rowLum[x] / 255;
			const i = rowOffset + x * 4;
			rgba[i] = Math.round(cr * lum);
			rgba[i + 1] = Math.round(cg * lum);
			rgba[i + 2] = Math.round(cb * lum);
			rgba[i + 3] = 255;
		}
	}

	return {
		width,
		height,
		pattern: 'grating',
		pitch,
		meanLuminance: lumSum / width,
		rgba,
	};
}

/**
 * Generates a tileable 2D bilinearly smoothed value-noise speckle (~50% mean luminance)
 * with isotropic edges for sensors whose firmware rejects periodic 1D gratings.
 */
export function generateSpeckleRgba(
	minSize: number,
	pitch: OpticalPitch,
	channel: OpticalColorChannel,
	seed = 0x51a7c9e3
): PatternRgbaBuffer {
	const cellPx = getSpeckleCellPx(pitch);
	const cells = Math.max(16, Math.min(96, Math.ceil(Math.max(128, minSize) / cellPx)));
	const width = cells * cellPx;
	const height = width;
	const rng = createSeededRng(seed);

	const lattice = new Float32Array(cells * cells);
	for (let i = 0; i < lattice.length; i++) {
		lattice[i] = rng();
	}

	const rgba = new Uint8ClampedArray(width * height * 4);
	const [cr, cg, cb] = getChannelRgb(channel);
	let lumSum = 0;

	for (let y = 0; y < height; y++) {
		const fy = y / cellPx;
		const cy0 = Math.floor(fy) % cells;
		const cy1 = (cy0 + 1) % cells;
		const ty = fy - Math.floor(fy);
		const sy = ty * ty * (3 - 2 * ty); // Smoothstep

		const row0 = cy0 * cells;
		const row1 = cy1 * cells;
		const dstRow = y * width * 4;

		for (let x = 0; x < width; x++) {
			const fx = x / cellPx;
			const cx0 = Math.floor(fx) % cells;
			const cx1 = (cx0 + 1) % cells;
			const tx = fx - Math.floor(fx);
			const sx = tx * tx * (3 - 2 * tx);

			const v00 = lattice[row0 + cx0];
			const v10 = lattice[row0 + cx1];
			const v01 = lattice[row1 + cx0];
			const v11 = lattice[row1 + cx1];

			const top = v00 + (v10 - v00) * sx;
			const bot = v01 + (v11 - v01) * sx;
			const raw = top + (bot - top) * sy;

			// Moderate 1.8x contrast gain reduces flat clipped dead zones inside 1 mm sensor FOV
			const lum = Math.max(0, Math.min(1, 0.5 + (raw - 0.5) * 1.8));
			lumSum += lum;

			const i = dstRow + x * 4;
			rgba[i] = Math.round(cr * lum);
			rgba[i + 1] = Math.round(cg * lum);
			rgba[i + 2] = Math.round(cb * lum);
			rgba[i + 3] = 255;
		}
	}

	return {
		width,
		height,
		pattern: 'speckle',
		pitch,
		meanLuminance: lumSum / (width * height),
		rgba,
	};
}

/**
 * Generates a tileable toroidal non-adjacent binary noise pattern (legacy mode).
 * Retained for A/B testing against grating/speckle patterns.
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

/** Dispatches to the requested optical stimulus pattern generator. */
export function generateStimulusPattern(
	physSize: number,
	pattern: OpticalPattern,
	pitch: OpticalPitch,
	channel: OpticalColorChannel,
	seed?: number
): PatternRgbaBuffer {
	if (pattern === 'blocks') {
		return generateBlocksRgba(physSize, pitch, channel, seed);
	}
	if (pattern === 'grating') {
		return generateGratingRgba(physSize, physSize, pitch, channel);
	}
	if (pattern === 'speckle') {
		return generateSpeckleRgba(physSize, pitch, channel, seed);
	}
	const cols = Math.min(320, Math.max(128, Math.ceil(Math.max(256, physSize) / pitch)));
	const buf = generateNonAdjacentNoiseRgba(cols, cols, pitch, channel, seed);
	return {
		width: buf.width,
		height: buf.height,
		pattern: 'noise',
		pitch,
		meanLuminance: buf.density,
		rgba: buf.rgba,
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

/** Detects heavily coarsened browser timestamps (e.g., Firefox RFP 100 ms / 1 ms buckets). */
export function detectCoarsenedTimestamps(timestamps: readonly number[]): boolean {
	if (timestamps.length < 6) return false;
	let integerCount = 0;
	let hundredMsCount = 0;
	for (const ts of timestamps) {
		if (!Number.isFinite(ts)) continue;
		const mod1 = Math.abs(ts - Math.round(ts));
		if (mod1 < 1e-4) integerCount++;
		const mod100 = Math.abs(ts - Math.round(ts / 100) * 100);
		if (mod100 < 1e-4) hundredMsCount++;
	}
	return hundredMsCount / timestamps.length >= 0.8 || integerCount / timestamps.length >= 0.98;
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
		| 'partial'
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
	readonly armRemainingMs: number;
	readonly settleDwellTargetMs: number;
	readonly quietElapsedMs: number;
	readonly calibrationElapsedMs: number;
	readonly calibrationPhase: 'pos' | 'gap' | 'neg';
	readonly calibrationSeenCounts: boolean;
	readonly calibrationDiag: CalibrationDiagnostics | null;
	readonly axisTracker: AxisTracker;
	readonly lastSampleMs: number | null;
	readonly lastMessage: string;
	readonly shouldDrawStimulus: boolean;

	arm(now: number, delayMs?: number): void;
	onFrame(rafTimestamp: number, now: number): StateMachineEvent;
	onPointerDelta(dx: number, dy: number, eventTs: number, perfNow: number): StateMachineEvent;
	abort(message?: string): StateMachineEvent;
	reset(): void;
}

/**
 * Pure deterministic step-response state machine for Optical Loop benchmarking.
 * Uses paired +X/-X axis calibration, settle deadband, ms-based continuous motion,
 * non-aborting sub-scanout jitter filtering, and distinct PARTIAL completion on retry cap.
 */
export function createOpticalStateMachine(
	config: OpticalConfig,
	rng: () => number = Math.random
): OpticalStateMachine {
	const targetTrials = config.trials;
	const maxRetries = Math.max(15, Math.ceil(targetTrials * 0.6));
	const stepSpeed = config.stepSpeed;
	const minCounts = config.minCounts;
	const settleDeadband = minCounts === 2 ? 1.5 : 0;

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

	let calibrationPhase: 'pos' | 'gap' | 'neg' = 'pos';
	let calibrationPhaseStartMs = 0;
	let calibrationStartMs = 0;
	let calibrationElapsedMs = 0;
	let lastCalMotionMs = 0;
	let calPosDx = 0;
	let calPosDy = 0;
	let calNegDx = 0;
	let calNegDy = 0;
	let calibrationSeenCounts = false;
	let calibrationDiag: CalibrationDiagnostics | null = null;
	let armDurationMs = ARM_DELAY_MS;

	let settleStartMs = 0;
	let settleDwellTargetMs = SETTLE_DWELL_MIN_MS;
	let lastMotionMs = 0;
	let quietElapsedMs = 0;
	let settleCumDx = 0;
	let settleCumDy = 0;

	let t0Now = 0;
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
		settleCumDx = 0;
		settleCumDy = 0;
		settleDwellTargetMs =
			SETTLE_DWELL_MIN_MS + rng() * (SETTLE_DWELL_MAX_MS - SETTLE_DWELL_MIN_MS);
		stimulusFrames = 0;
		stimCumDx = 0;
		stimCumDy = 0;
		stimulusMoving = false;
		shouldDrawStimulus = false;
	}

	function enterCalibration(now: number) {
		state = 'CALIBRATING';
		calibrationPhase = 'pos';
		calibrationStartMs = now;
		calibrationPhaseStartMs = now;
		calibrationElapsedMs = 0;
		lastCalMotionMs = now;
		calPosDx = 0;
		calPosDy = 0;
		calNegDx = 0;
		calNegDy = 0;
		calibrationSeenCounts = false;
		calibrationDiag = null;
		lastMessage = 'Calibrating paired +X/-X sensor axis...';
	}

	function finalizeCalibration(now: number): StateMachineEvent {
		const diag = scoreCalibrationPair(calPosDx, calPosDy, calNegDx, calNegDy);
		calibrationDiag = diag;

		if (diag.posMag === 0 && diag.negMag === 0) {
			state = 'DIAGNOSTIC_PAUSE';
			lastMessage =
				'No optical tracking detected (0 ct). Click Auto-Find to probe patterns, try Noise Fine (1px) for laser mice, Red channel, or tape over the mouse IR LED hole on glossy/OLED panels.';
			return { type: 'calibration_failed', message: lastMessage };
		}

		if (diag.posMag < CALIBRATION_MIN_COUNTS || diag.negMag < CALIBRATION_MIN_COUNTS) {
			state = 'DIAGNOSTIC_PAUSE';
			lastMessage = `Weak/one-sided sensor lock (+X: ${Math.round(diag.posMag)} ct, -X: ${Math.round(diag.negMag)} ct). Hold flat on target, click Auto-Find, or try Noise Fine / Red channel.`;
			return { type: 'calibration_failed', message: lastMessage };
		}

		if (!diag.passed) {
			const cosLabel = diag.cosSim !== null ? diag.cosSim.toFixed(2) : '--';
			state = 'DIAGNOSTIC_PAUSE';
			lastMessage = `Unstable calibration direction (+X: ${Math.round(diag.posMag)} ct, -X: ${Math.round(diag.negMag)} ct, cos ${cosLabel}). Hold still and try Auto-Find or Speckle pattern.`;
			return { type: 'calibration_failed', message: lastMessage };
		}

		// Pre-lock the sensor axis from verified paired (+X - -X) displacement
		const ax = calPosDx - calNegDx;
		const ay = calPosDy - calNegDy;
		const norm = Math.hypot(ax, ay);
		axisTracker = {
			hasAxis: true,
			refX: norm > 1e-6 ? ax / norm : 1,
			refY: norm > 1e-6 ? ay / norm : 0,
			samples: 2,
			matched: 0,
			checked: 0,
		};
		enterSettleGate(now);
		lastMessage = 'Paired +X/-X axis locked. Measuring trials...';
		return { type: 'calibration_ok', message: lastMessage };
	}

	function recordRejection(reason: 'timeout' | 'axis', now: number, message: string): StateMachineEvent {
		rejected[reason]++;
		rejected.total++;
		retriesUsed++;
		stimulusMoving = false;
		shouldDrawStimulus = false;
		lastMessage = message;

		if (retriesUsed >= maxRetries) {
			state = 'PARTIAL';
			lastMessage = `Stopped early with ${samples.length}/${targetTrials} valid trials (retry cap reached). Try Coarse pitch or Speckle pattern.`;
			return { type: 'partial', reason, message: lastMessage };
		}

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
		get armRemainingMs() { return armRemainingMs; },
		get settleDwellTargetMs() { return settleDwellTargetMs; },
		get quietElapsedMs() { return quietElapsedMs; },
		get calibrationElapsedMs() { return calibrationElapsedMs; },
		get calibrationPhase() { return calibrationPhase; },
		get calibrationSeenCounts() { return calibrationSeenCounts; },
		get calibrationDiag() { return calibrationDiag; },
		get axisTracker() { return axisTracker; },
		get lastSampleMs() { return lastSampleMs; },
		get lastMessage() { return lastMessage; },
		get shouldDrawStimulus() { return shouldDrawStimulus; },

		arm(now: number, delayMs = ARM_DELAY_MS) {
			samples = [];
			rejected = { fast: 0, timeout: 0, axis: 0, total: 0 };
			retriesUsed = 0;
			nextTrialFlip = 0;
			currentDir = 1;
			stimulusFrames = 0;
			calibrationPhase = 'pos';
			calibrationElapsedMs = 0;
			lastCalMotionMs = now;
			calPosDx = 0;
			calPosDy = 0;
			calNegDx = 0;
			calNegDy = 0;
			calibrationSeenCounts = false;
			calibrationDiag = null;
			armDurationMs = Math.max(0, delayMs);
			armStartMs = now;
			armRemainingMs = armDurationMs;
			t0Now = 0;
			stimCumDx = 0;
			stimCumDy = 0;
			settleCumDx = 0;
			settleCumDy = 0;
			stimulusMoving = false;
			shouldDrawStimulus = false;
			axisTracker = createAxisTracker();
			lastSampleMs = null;
			lastMessage = 'Hold mouse flat and lightly still...';
			state = 'ARM_DELAY';
		},

		onFrame(_rafTimestamp: number, now: number): StateMachineEvent {
			shouldDrawStimulus = false;

			if (state === 'ARM_DELAY') {
				armRemainingMs = Math.max(0, armDurationMs - (now - armStartMs));
				if (armRemainingMs <= 0) {
					enterCalibration(now);
					return { type: 'arm_complete' };
				}
				return { type: 'none' };
			}

			if (state === 'CALIBRATING') {
				calibrationElapsedMs = now - calibrationStartMs;
				const phaseElapsed = now - calibrationPhaseStartMs;

				if (calibrationPhase === 'pos') {
					const posMag = Math.hypot(calPosDx, calPosDy);
					if (
						phaseElapsed >= CALIBRATION_SWEEP_MS ||
						(phaseElapsed >= CALIBRATION_EARLY_MS && posMag >= CALIBRATION_EARLY_COUNTS)
					) {
						calibrationPhase = 'gap';
						calibrationPhaseStartMs = now;
						lastCalMotionMs = now;
						return { type: 'none' };
					}
					offsetX += stepSpeed;
					shouldDrawStimulus = true;
					return { type: 'none' };
				}

				if (calibrationPhase === 'gap') {
					const quietMs = now - lastCalMotionMs;
					if (
						phaseElapsed >= CALIBRATION_GAP_MAX_MS ||
						(phaseElapsed >= CALIBRATION_GAP_MS && quietMs >= CALIBRATION_GAP_QUIET_MS)
					) {
						calibrationPhase = 'neg';
						calibrationPhaseStartMs = now;
					}
					return { type: 'none' };
				}

				// calibrationPhase === 'neg'
				const negMag = Math.hypot(calNegDx, calNegDy);
				if (
					phaseElapsed >= CALIBRATION_SWEEP_MS ||
					(phaseElapsed >= CALIBRATION_EARLY_MS && negMag >= CALIBRATION_EARLY_COUNTS)
				) {
					return finalizeCalibration(now);
				}
				offsetX -= stepSpeed;
				shouldDrawStimulus = true;
				return { type: 'none' };
			}

			if (state === 'SETTLE_GATE') {
				const totalElapsed = now - settleStartMs;
				quietElapsedMs = now - lastMotionMs;
				if (totalElapsed >= SETTLE_TIMEOUT_MS) {
					state = 'DIAGNOSTIC_PAUSE';
					lastMessage =
						'Hand drift or ambient sensor noise prevented a steady settle gate (3 s). Hold lightly still or enable 2-Count Guard.';
					return { type: 'settle_timeout', message: lastMessage };
				}
				if (totalElapsed >= settleDwellTargetMs && quietElapsedMs >= SETTLE_QUIET_MS) {
					currentDir = nextTrialFlip % 2 === 0 ? 1 : -1;
					offsetX += currentDir * stepSpeed;
					stimulusFrames = 1;
					stimulusMoving = true;
					shouldDrawStimulus = true;
					stimCumDx = 0;
					stimCumDy = 0;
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
				// Move continuously by wall-clock duration (~220 ms) regardless of 60-500 Hz refresh rate
				if (stimulusMoving && elapsed < STIMULUS_MAX_DURATION_MS && stimulusFrames < STIMULUS_MAX_FRAMES) {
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
				lastCalMotionMs = perfNow;
				if (calibrationPhase === 'pos') {
					calPosDx += dx;
					calPosDy += dy;
				} else if (calibrationPhase === 'neg') {
					calNegDx += dx;
					calNegDy += dy;
				}
				return { type: 'none' };
			}

			if (state === 'SETTLE_GATE') {
				if (settleDeadband > 0) {
					settleCumDx += dx;
					settleCumDy += dy;
					if (Math.hypot(settleCumDx, settleCumDy) < settleDeadband) {
						return { type: 'none' };
					}
					settleCumDx = 0;
					settleCumDy = 0;
				}
				lastMotionMs = perfNow;
				quietElapsedMs = 0;
				return { type: 'none' };
			}

			if (state === 'STIMULUS_ACTIVE') {
				const loopMs = eventTs - t0Now;

				// Ignore sub-scanout / negative queued micro-shake ticks without aborting the trial
				if (loopMs < OUTLIER_MIN_MS) {
					rejected.fast++;
					return { type: 'none' };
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
			if (state === 'IDLE' || state === 'COMPLETE' || state === 'PARTIAL') {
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
			calibrationPhase = 'pos';
			calibrationElapsedMs = 0;
			lastCalMotionMs = 0;
			calPosDx = 0;
			calPosDy = 0;
			calNegDx = 0;
			calNegDy = 0;
			calibrationSeenCounts = false;
			calibrationDiag = null;
			offsetX = 0;
			offsetY = 0;
			armDurationMs = ARM_DELAY_MS;
			armRemainingMs = ARM_DELAY_MS;
			quietElapsedMs = 0;
			settleCumDx = 0;
			settleCumDy = 0;
			t0Now = 0;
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
