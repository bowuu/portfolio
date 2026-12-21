import { describe, expect, it } from 'vitest';
import {
	UPLOAD_MAX_CHUNK_BYTES,
	UPLOAD_MAX_STREAMS,
	UPLOAD_MIN_CHUNK_BYTES,
	classifyUploadFailure,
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

	it('computes exact single-chunk slow mobile upload rate across extended wait', () => {
		const acc = createUploadAccumulator(0, 500);
		// 64 KB completes at 4.2s on a slow cellular uplink
		acc.recordCompletion(64 * 1024, 0, 4200);
		// (64 * 1024 * 8) / 4.2e6 ≈ 0.1248 Mbps even after warmup proration
		expect(acc.getThroughputMbps()).toBeCloseTo((64 * 1024 * 8) / (4.2 * 1_000_000), 4);
		expect(acc.getDurationDisplaySec()).toBe(4);
	});

	it('falls back to pre-warmup completions and handles zero bytes cleanly', () => {
		const empty = createUploadAccumulator(100, 500);
		expect(empty.getThroughputMbps()).toBe(0);
		expect(empty.getDurationDisplaySec()).toBe(1);

		const earlyOnly = createUploadAccumulator(0, 500);
		earlyOnly.recordCompletion(250_000, 0, 200);
		expect(earlyOnly.getThroughputMbps()).toBeCloseTo(10, 4);
	});

	it('formats transfer sizes and classifies upload failures accurately', () => {
		expect(formatTransferSize(0)).toBe('0 KB');
		expect(formatTransferSize(64 * 1024)).toBe('64 KB');
		expect(formatTransferSize(1024 * 1024)).toBe('1.0 MB');
		expect(formatTransferSize(152.6 * 1024 * 1024)).toBe('152.6 MB');

		expect(classifyUploadFailure({ hadProgress: false, timedOut: false })).toBe('blocked');
		expect(classifyUploadFailure({ hadProgress: true, timedOut: false })).toBe('timed_out');
		expect(classifyUploadFailure({ hadProgress: false, timedOut: true })).toBe('timed_out');
	});
});
