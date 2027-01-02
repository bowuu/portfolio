import { describe, expect, it } from 'vitest';
import {
	UPLOAD_MAX_CHUNK_BYTES,
	UPLOAD_MAX_STREAMS,
	UPLOAD_MIN_CHUNK_BYTES,
	WATCHDOG_MAX_TIMEOUT_MS,
	WATCHDOG_MIN_TIMEOUT_MS,
	classifyUploadFailure,
	computeBaselinePing,
	computeMedianPing,
	createUploadAccumulator,
	formatTransferSize,
	getNextUploadPlan,
} from './networkTest';

describe('networkTest helpers', () => {
	it('ramps upload chunk size and stream concurrency smoothly across link speeds', () => {
		// Fast fiber (<80ms for 64 KB): jumps to 256 KB and full 6 HTTP/1.1 streams
		expect(getNextUploadPlan(UPLOAD_MIN_CHUNK_BYTES, 25, 1)).toEqual({
			nextChunkBytes: 256 * 1024,
			nextTargetStreams: UPLOAD_MAX_STREAMS,
		});
		// Caps at 4 MB
		expect(getNextUploadPlan(2 * 1024 * 1024, 50, 6)).toEqual({
			nextChunkBytes: UPLOAD_MAX_CHUNK_BYTES,
			nextTargetStreams: UPLOAD_MAX_STREAMS,
		});

		// Moderate link (80–199ms): doubles chunk and steps streams 1 -> 4 -> 6
		expect(getNextUploadPlan(UPLOAD_MIN_CHUNK_BYTES, 120, 1)).toEqual({
			nextChunkBytes: 128 * 1024,
			nextTargetStreams: 4,
		});
		expect(getNextUploadPlan(128 * 1024, 150, 4)).toEqual({
			nextChunkBytes: 256 * 1024,
			nextTargetStreams: UPLOAD_MAX_STREAMS,
		});

		// Slower mobile link (200–749ms): keeps 64 KB and uses 2 streams
		expect(getNextUploadPlan(UPLOAD_MIN_CHUNK_BYTES, 300, 1)).toEqual({
			nextChunkBytes: UPLOAD_MIN_CHUNK_BYTES,
			nextTargetStreams: 2,
		});

		// Very slow link (>1200ms): steps larger chunks back down without exceeding floor
		expect(getNextUploadPlan(512 * 1024, 1500, 2)).toEqual({
			nextChunkBytes: 256 * 1024,
			nextTargetStreams: 2,
		});
		expect(getNextUploadPlan(UPLOAD_MIN_CHUNK_BYTES, 2000, 1)).toEqual({
			nextChunkBytes: UPLOAD_MIN_CHUNK_BYTES,
			nextTargetStreams: 1,
		});
	});

	it('excludes dead post-abort tail time and fixes out-of-order steady window starts', () => {
		const acc = createUploadAccumulator(0, 500);
		// Worker A starts inside steady window and finishes first at 600ms (1 MB)
		acc.recordCompletion(1_000_000, 550, 600);
		// Worker B straddles the 500ms warmup boundary (400ms -> 650ms, 500 KB -> 300 KB steady)
		acc.recordCompletion(500_000, 400, 650);
		// Steady span must start at 500ms (not 550ms) and end at 650ms (last ACK, not abort time)
		expect(acc.steadyStartTime).toBe(500);
		expect(acc.steadyEndTime).toBe(650);
		expect(acc.steadyBytes).toBeCloseTo(1_300_000, 3);
		expect(acc.getThroughputMbps()).toBeCloseTo((1_300_000 * 8) / (0.15 * 1_000_000), 4);
		expect(acc.totalBytes).toBe(1_500_000);
		expect(acc.completedChunks).toBe(2);
	});

	it('uses upper-middle trimmed mean across proportional 500ms buckets to resist stalled sockets', () => {
		const acc = createUploadAccumulator(0, 1000, 500);
		// Warmup (0–1000ms)
		acc.recordCompletion(10_000_000, 0, 1000);
		// Steady 1000–6000ms: mostly 480 Mbps (30 MB per 500 ms), two stalled 120 Mbps buckets (7.5 MB), one 640 Mbps spike (40 MB)
		const bucketMB = [30, 30, 7.5, 7.5, 30, 30, 30, 30, 30, 40];
		for (let i = 0; i < bucketMB.length; i++) {
			const start = 1000 + i * 500;
			acc.recordCompletion(bucketMB[i] * 1_000_000, start, start + 500);
		}
		// Raw mean across steady window is dragged down by the two 120 Mbps stalls (< 430 Mbps)
		expect(acc.getRawCumulativeMbps()).toBeLessThan(430);
		// Upper-middle trimmed mean drops the stalled buckets and the 640 Mbps spike -> exactly 480 Mbps
		expect(acc.getThroughputMbps()).toBeCloseTo(480, 2);
		expect(acc.getDurationDisplaySec()).toBe(6);
	});

	it('spreads multi-bucket chunks proportionally without sawtooth spikes', () => {
		const acc = createUploadAccumulator(0, 1000, 500);
		// Single sustained transfer spanning 0..4500ms at exact constant 400 Mbps (50 MB / s = 225 MB)
		acc.recordCompletion(225_000_000, 0, 4500);
		expect(acc.getThroughputMbps()).toBeCloseTo(400, 2);
	});

	it('computes exact single-chunk slow mobile upload rate across extended wait', () => {
		const acc = createUploadAccumulator(0, 1000, 500);
		// 64 KB completes at 4.2s on a slow cellular uplink
		acc.recordCompletion(64 * 1024, 0, 4200);
		// (64 * 1024 * 8) / 4.2e6 ≈ 0.1248 Mbps even with proportional buckets
		expect(acc.getThroughputMbps()).toBeCloseTo((64 * 1024 * 8) / (4.2 * 1_000_000), 4);
		expect(acc.getDurationDisplaySec()).toBe(4);
	});

	it('arms the stalled-socket watchdog only on fast links with >= 3 chunks', () => {
		const slow = createUploadAccumulator(0, 1000);
		slow.recordCompletion(64 * 1024, 0, 500);
		slow.recordCompletion(64 * 1024, 500, 1000);
		// Fewer than 3 chunks -> disabled
		expect(slow.getStallTimeoutMs()).toBeNull();
		slow.recordCompletion(64 * 1024, 1000, 1500);
		// ~1 Mbps link -> still disabled
		expect(slow.getStallTimeoutMs()).toBeNull();

		const fast = createUploadAccumulator(0, 1000);
		// 4 MB in 350ms (~91 Mbps per stream) -> arms at floor 1500ms
		fast.recordCompletion(4_000_000, 0, 350);
		fast.recordCompletion(4_000_000, 350, 700);
		fast.recordCompletion(4_000_000, 700, 1050);
		expect(fast.getStallTimeoutMs()).toBe(WATCHDOG_MIN_TIMEOUT_MS);

		const mid = createUploadAccumulator(0, 1000);
		// 4 MB in 600ms (~53 Mbps) -> 600 * 3.5 = 2100ms
		mid.recordCompletion(4_000_000, 0, 600);
		mid.recordCompletion(4_000_000, 600, 1200);
		mid.recordCompletion(4_000_000, 1200, 1800);
		expect(mid.getStallTimeoutMs()).toBe(2100);

		const capped = createUploadAccumulator(0, 1000);
		// 4 MB in 1000ms (32 Mbps) -> capped at 3000ms
		capped.recordCompletion(4_000_000, 0, 1000);
		capped.recordCompletion(4_000_000, 1000, 2000);
		capped.recordCompletion(4_000_000, 2000, 3000);
		expect(capped.getStallTimeoutMs()).toBe(WATCHDOG_MAX_TIMEOUT_MS);
	});

	it('uses 25th percentile for ping baseline and p50 median for bloat comparison', () => {
		expect(computeBaselinePing([])).toBe(0);
		expect(computeBaselinePing([19, 20, 20, 21, 21, 22, 53, 88, 120, 140, 20, 21, 20, 22, 19, 21])).toBe(20);
		expect(computeBaselinePing([18, 20, 22, 24])).toBe(18);
		expect(computeMedianPing([])).toBe(0);
		expect(computeMedianPing([18, 20, 22, 24, 90])).toBe(22);
		expect(computeMedianPing([10, 20, 30, 40])).toBe(30);
	});

	it('falls back to pre-warmup completions and handles zero bytes cleanly', () => {
		const empty = createUploadAccumulator(100, 1000);
		expect(empty.getThroughputMbps()).toBe(0);
		expect(empty.getDurationDisplaySec()).toBe(1);

		const earlyOnly = createUploadAccumulator(0, 1000);
		earlyOnly.recordCompletion(250_000, 0, 200);
		expect(earlyOnly.getThroughputMbps()).toBeCloseTo(10, 4);
	});

	it('formats transfer sizes and classifies upload failures accurately', () => {
		expect(formatTransferSize(0)).toBe('0 KiB');
		expect(formatTransferSize(Number.NaN)).toBe('0 KiB');
		expect(formatTransferSize(Number.POSITIVE_INFINITY)).toBe('0 KiB');
		expect(formatTransferSize(64 * 1024)).toBe('64 KiB');
		expect(formatTransferSize(1024 * 1024)).toBe('1.0 MiB');
		expect(formatTransferSize(152.6 * 1024 * 1024)).toBe('152.6 MiB');

		const acc = createUploadAccumulator(0, 1000);
		acc.recordCompletion(Number.NaN, 1000, 1500);
		acc.recordCompletion(1000, Number.NaN, 1500);
		acc.recordCompletion(1000, 1000, Number.POSITIVE_INFINITY);
		expect(acc.totalBytes).toBe(0);
		expect(acc.completedChunks).toBe(0);
		expect(acc.getThroughputMbps()).toBe(0);

		expect(classifyUploadFailure({ hadProgress: false, timedOut: false })).toBe('blocked');
		expect(classifyUploadFailure({ hadProgress: true, timedOut: false })).toBe('interrupted');
		expect(classifyUploadFailure({ hadProgress: false, timedOut: true })).toBe('timed_out');
		expect(classifyUploadFailure({ hadProgress: true, timedOut: true })).toBe('timed_out');
	});

	it('clamps upload plan boundaries and ignores invalid/zero-duration accumulator edge cases', () => {
		expect(getNextUploadPlan(1024, 50, 0)).toEqual({
			nextChunkBytes: UPLOAD_MIN_CHUNK_BYTES * 4,
			nextTargetStreams: UPLOAD_MAX_STREAMS,
		});
		expect(getNextUploadPlan(UPLOAD_MAX_CHUNK_BYTES * 4, 900, 99)).toEqual({
			nextChunkBytes: UPLOAD_MAX_CHUNK_BYTES,
			nextTargetStreams: UPLOAD_MAX_STREAMS,
		});
		// Boundary thresholds: 80ms enters 2x tier, 200ms enters steady-chunk tier, 750ms holds size
		expect(getNextUploadPlan(UPLOAD_MIN_CHUNK_BYTES, 80, 1).nextChunkBytes).toBe(UPLOAD_MIN_CHUNK_BYTES * 2);
		expect(getNextUploadPlan(UPLOAD_MIN_CHUNK_BYTES, 200, 1)).toEqual({
			nextChunkBytes: UPLOAD_MIN_CHUNK_BYTES,
			nextTargetStreams: 2,
		});
		expect(getNextUploadPlan(128 * 1024, 750, 3)).toEqual({
			nextChunkBytes: 128 * 1024,
			nextTargetStreams: 3,
		});

		const acc = createUploadAccumulator(0, 1000, 500);
		acc.recordCompletion(0, 0, 100);
		acc.recordCompletion(-50, 0, 100);
		acc.recordCompletion(1000, 500, 400); // doneNow < reqStart ignored
		expect(acc.completedChunks).toBe(0);

		// Zero-duration completion distributes into bucket without dividing by zero
		acc.recordCompletion(125_000, 1100, 1100);
		expect(acc.completedChunks).toBe(1);
		expect(acc.steadyBytes).toBe(125_000);
		expect(Number.isFinite(acc.getThroughputMbps())).toBe(true);
		expect(formatTransferSize(1)).toBe('1 KiB');

		// Rolling duration window caps at 16 samples and falls back cleanly with < 3 steady buckets
		for (let i = 0; i < 20; i++) {
			acc.recordCompletion(100_000, 1100 + i * 50, 1150 + i * 50);
		}
		expect(acc.completedChunks).toBe(21);
		expect(acc.getThroughputMbps()).toBeCloseTo(acc.getRawCumulativeMbps(), 4);
	});
});
