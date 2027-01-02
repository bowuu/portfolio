// src/lib/networkTest.ts
// Pure adaptive sizing, bucketed steady-state throughput accumulation, stall watchdog, and ping helpers.

export const UPLOAD_ENDPOINT = 'https://speed.cloudflare.com/__up';
export const UPLOAD_MIN_CHUNK_BYTES = 64 * 1024; // 64 KB
export const UPLOAD_MAX_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB
export const UPLOAD_MAX_STREAMS = 6; // Matches browser HTTP/1.1 per-origin connection limit
export const UPLOAD_DURATION_SEC = 6.0;
export const UPLOAD_MAX_WAIT_SEC = 8.0;
export const UPLOAD_WARMUP_MS = 1000;
export const UPLOAD_BUCKET_MS = 500;
export const WATCHDOG_MIN_RATE_MBPS = 10;
export const WATCHDOG_MIN_TIMEOUT_MS = 1500;
export const WATCHDOG_MAX_TIMEOUT_MS = 3000;

export interface UploadPlan {
	nextChunkBytes: number;
	nextTargetStreams: number;
}

export interface UploadAccumulator {
	readonly totalBytes: number;
	readonly completedChunks: number;
	readonly steadyBytes: number;
	readonly steadyStartTime: number;
	readonly steadyEndTime: number;
	readonly lastDoneTime: number;
	recordCompletion(chunkBytes: number, reqStart: number, doneNow: number): void;
	getThroughputMbps(): number;
	getRawCumulativeMbps(): number;
	getDurationDisplaySec(): number;
	getStallTimeoutMs(): number | null;
}

export function getNextUploadPlan(
	currentChunkBytes: number,
	reqMs: number,
	currentTargetStreams: number
): UploadPlan {
	const clampedChunk = Math.max(UPLOAD_MIN_CHUNK_BYTES, Math.min(UPLOAD_MAX_CHUNK_BYTES, currentChunkBytes));
	const clampedStreams = Math.max(1, Math.min(UPLOAD_MAX_STREAMS, currentTargetStreams));

	if (reqMs < 80) {
		return {
			nextChunkBytes: Math.min(UPLOAD_MAX_CHUNK_BYTES, clampedChunk * 4),
			nextTargetStreams: UPLOAD_MAX_STREAMS,
		};
	}
	if (reqMs < 200) {
		return {
			nextChunkBytes: Math.min(UPLOAD_MAX_CHUNK_BYTES, clampedChunk * 2),
			nextTargetStreams: Math.min(UPLOAD_MAX_STREAMS, clampedStreams < 4 ? 4 : UPLOAD_MAX_STREAMS),
		};
	}
	if (reqMs < 750) {
		return {
			nextChunkBytes: clampedChunk,
			nextTargetStreams: Math.min(UPLOAD_MAX_STREAMS, Math.max(clampedStreams, 2)),
		};
	}
	if (reqMs > 1200 && clampedChunk > UPLOAD_MIN_CHUNK_BYTES) {
		return {
			nextChunkBytes: Math.max(UPLOAD_MIN_CHUNK_BYTES, Math.floor(clampedChunk / 2)),
			nextTargetStreams: clampedStreams,
		};
	}
	return {
		nextChunkBytes: clampedChunk,
		nextTargetStreams: clampedStreams,
	};
}

export function computeBaselinePing(pings: number[]): number {
	if (pings.length === 0) return 0;
	const sorted = [...pings].sort((a, b) => a - b);
	// 25th percentile resists isolated post-burst or queueing spikes while staying close to median on clean lines
	const idx = Math.floor((sorted.length - 1) * 0.25);
	return Math.round(sorted[idx]);
}

export function computeMedianPing(pings: number[]): number {
	if (pings.length === 0) return 0;
	const sorted = [...pings].sort((a, b) => a - b);
	return Math.round(sorted[Math.floor(sorted.length / 2)]);
}

export function createUploadAccumulator(
	startTime: number,
	warmupMs = UPLOAD_WARMUP_MS,
	bucketMs = UPLOAD_BUCKET_MS
): UploadAccumulator {
	const steadyWindowStart = startTime + warmupMs;
	const warmupBuckets = Math.ceil(warmupMs / bucketMs);
	const bucketBytes: number[] = [];
	const recentDurationsMs: number[] = [];
	let totalBytes = 0;
	let completedChunks = 0;
	let steadyBytes = 0;
	let steadyStartTime = 0;
	let steadyEndTime = 0;
	let lastDoneTime = startTime;

	const getRawCumulativeMbps = (): number => {
		if (totalBytes <= 0) return 0;
		if (steadyBytes > 0 && steadyStartTime > 0 && steadyEndTime > steadyStartTime) {
			const elapsedSec = Math.max((steadyEndTime - steadyStartTime) / 1000, 0.001);
			return (steadyBytes * 8) / (elapsedSec * 1_000_000);
		}
		const fallbackElapsedSec = Math.max((lastDoneTime - startTime) / 1000, 0.001);
		return (totalBytes * 8) / (fallbackElapsedSec * 1_000_000);
	};

	const getCompleteBucketRatesMbps = (): number[] => {
		const endBucketExclusive = Math.floor((lastDoneTime - startTime) / bucketMs);
		if (endBucketExclusive <= warmupBuckets) return [];
		const bucketSec = bucketMs / 1000;
		const rates: number[] = [];
		for (let b = warmupBuckets; b < endBucketExclusive; b++) {
			rates.push(((bucketBytes[b] ?? 0) * 8) / (bucketSec * 1_000_000));
		}
		return rates;
	};

	return {
		get totalBytes() {
			return totalBytes;
		},
		get completedChunks() {
			return completedChunks;
		},
		get steadyBytes() {
			return steadyBytes;
		},
		get steadyStartTime() {
			return steadyStartTime;
		},
		get steadyEndTime() {
			return steadyEndTime;
		},
		get lastDoneTime() {
			return lastDoneTime;
		},
		recordCompletion(chunkBytes: number, reqStart: number, doneNow: number) {
			if (!Number.isFinite(chunkBytes) || !Number.isFinite(reqStart) || !Number.isFinite(doneNow)) return;
			if (chunkBytes <= 0 || doneNow < reqStart) return;
			totalBytes += chunkBytes;
			completedChunks++;
			if (doneNow > lastDoneTime) lastDoneTime = doneNow;

			const reqDuration = doneNow - reqStart;
			recentDurationsMs.push(Math.max(1, reqDuration));
			if (recentDurationsMs.length > 16) recentDurationsMs.shift();

			// Distribute chunk bytes proportionally across every 500 ms bucket it overlapped to prevent sawtooth spikes
			const firstBucket = Math.max(0, Math.floor((reqStart - startTime) / bucketMs));
			const lastBucket = Math.max(firstBucket, Math.floor((doneNow - startTime) / bucketMs));
			if (reqDuration <= 0) {
				bucketBytes[firstBucket] = (bucketBytes[firstBucket] ?? 0) + chunkBytes;
			} else {
				for (let b = firstBucket; b <= lastBucket; b++) {
					const bStart = startTime + b * bucketMs;
					const bEnd = bStart + bucketMs;
					const overlap = Math.max(0, Math.min(doneNow, bEnd) - Math.max(reqStart, bStart));
					if (overlap > 0) {
						bucketBytes[b] = (bucketBytes[b] ?? 0) + chunkBytes * (overlap / reqDuration);
					}
				}
			}

			if (doneNow > steadyWindowStart) {
				const overlapStart = Math.max(reqStart, steadyWindowStart);
				steadyStartTime = steadyStartTime === 0 ? overlapStart : Math.min(steadyStartTime, overlapStart);
				if (doneNow > steadyEndTime) steadyEndTime = doneNow;
				const clampedDur = Math.max(1, reqDuration);
				const steadyOverlap = reqStart >= steadyWindowStart ? 1 : (doneNow - steadyWindowStart) / clampedDur;
				steadyBytes += chunkBytes * Math.max(0, Math.min(1, steadyOverlap));
			}
		},
		getRawCumulativeMbps,
		getThroughputMbps() {
			if (totalBytes <= 0) return 0;
			const bucketRates = getCompleteBucketRatesMbps();
			if (bucketRates.length >= 3) {
				const sorted = bucketRates.sort((a, b) => a - b);
				// Upper-middle trimmed mean ([p50, p90)): drops stalled/ramping lower half and top single spike
				const lo = Math.floor(sorted.length * 0.5);
				const hi = Math.max(lo + 1, Math.floor(sorted.length * 0.9));
				let sum = 0;
				for (let i = lo; i < hi; i++) sum += sorted[i];
				return sum / (hi - lo);
			}
			return getRawCumulativeMbps();
		},
		getDurationDisplaySec() {
			return Math.max(1, Math.round((lastDoneTime - startTime) / 1000));
		},
		getStallTimeoutMs() {
			if (completedChunks < 3 || recentDurationsMs.length < 3) return null;
			// Only arm stall recycling on fast links so slow cellular connections never abort valid chunks
			if (getRawCumulativeMbps() < WATCHDOG_MIN_RATE_MBPS) return null;
			const sorted = [...recentDurationsMs].sort((a, b) => a - b);
			const medianMs = sorted[Math.floor(sorted.length / 2)];
			return Math.min(WATCHDOG_MAX_TIMEOUT_MS, Math.max(WATCHDOG_MIN_TIMEOUT_MS, Math.round(medianMs * 3.5)));
		},
	};
}

export function formatTransferSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 KiB';
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function classifyUploadFailure(input: {
	hadProgress: boolean;
	timedOut: boolean;
}): 'timed_out' | 'interrupted' | 'blocked' {
	if (input.timedOut) return 'timed_out';
	if (input.hadProgress) return 'interrupted';
	return 'blocked';
}
