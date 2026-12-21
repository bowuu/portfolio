// src/lib/networkTest.ts
// Pure adaptive sizing, steady-state throughput accumulation, and formatting helpers for NetworkTest.

export const UPLOAD_ENDPOINT = 'https://speed.cloudflare.com/__up';
export const UPLOAD_MIN_CHUNK_BYTES = 64 * 1024; // 64 KB
export const UPLOAD_MAX_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB
export const UPLOAD_MAX_STREAMS = 6; // Matches browser HTTP/1.1 per-origin connection limit
export const UPLOAD_DURATION_SEC = 3.0;
export const UPLOAD_MAX_WAIT_SEC = 8.0;
export const UPLOAD_WARMUP_MS = 500;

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
	getDurationDisplaySec(): number;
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

export function createUploadAccumulator(startTime: number, warmupMs = UPLOAD_WARMUP_MS): UploadAccumulator {
	const steadyWindowStart = startTime + warmupMs;
	let totalBytes = 0;
	let completedChunks = 0;
	let steadyBytes = 0;
	let steadyStartTime = 0;
	let steadyEndTime = 0;
	let lastDoneTime = startTime;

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
			if (chunkBytes <= 0 || doneNow < reqStart) return;
			totalBytes += chunkBytes;
			completedChunks++;
			if (doneNow > lastDoneTime) lastDoneTime = doneNow;

			if (doneNow > steadyWindowStart) {
				const overlapStart = Math.max(reqStart, steadyWindowStart);
				steadyStartTime = steadyStartTime === 0 ? overlapStart : Math.min(steadyStartTime, overlapStart);
				if (doneNow > steadyEndTime) steadyEndTime = doneNow;
				const reqDuration = Math.max(1, doneNow - reqStart);
				const steadyOverlap = reqStart >= steadyWindowStart ? 1 : (doneNow - steadyWindowStart) / reqDuration;
				steadyBytes += chunkBytes * Math.max(0, Math.min(1, steadyOverlap));
			}
		},
		getThroughputMbps() {
			if (totalBytes <= 0) return 0;
			if (steadyBytes > 0 && steadyStartTime > 0 && steadyEndTime > steadyStartTime) {
				const elapsedSec = Math.max((steadyEndTime - steadyStartTime) / 1000, 0.001);
				return (steadyBytes * 8) / (elapsedSec * 1_000_000);
			}
			const fallbackElapsedSec = Math.max((lastDoneTime - startTime) / 1000, 0.001);
			return (totalBytes * 8) / (fallbackElapsedSec * 1_000_000);
		},
		getDurationDisplaySec() {
			return Math.max(1, Math.round((lastDoneTime - startTime) / 1000));
		},
	};
}

export function formatTransferSize(bytes: number): string {
	if (bytes <= 0) return '0 KB';
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function classifyUploadFailure(input: {
	hadProgress: boolean;
	timedOut: boolean;
}): 'timed_out' | 'blocked' {
	return input.timedOut || input.hadProgress ? 'timed_out' : 'blocked';
}
