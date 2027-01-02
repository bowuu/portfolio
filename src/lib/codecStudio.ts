// src/lib/codecStudio.ts
// WebCodecs Hardware & Software Transcoding Studio (Decode / Encode / Loopback + Pixel Loupe + Diff/Heatmap)

import { escapeHtml, openModalFocus, closeModalFocus, hasActiveModal, requestElementFullscreen, exitAnyFullscreen } from './ui';
import { pushModalHistory, popModalHistory } from './modalHistory';
import { probeMcEncoderPower, buildWebrtcEncoderContentTypes } from './telemetry';

export interface CodecStudioOptions {
	onBeforeOpen?: () => void;
}

interface FrameQuality {
	psnr: number;
	ssim: number;
}

export type HwProbeStatus = 'hw' | 'unk' | 'sw' | 'na';

export interface CodecCap {
	encSupported: boolean;
	encHw: HwProbeStatus;
	encSw: boolean;
	decSupported: boolean;
	decHw: HwProbeStatus;
	decSw: boolean;
}

export type CodecBadgeKind =
	| 'hw'
	| 'hw-dec'
	| 'hw-dec-unk'
	| 'hw-dec-na'
	| 'hw-enc'
	| 'hw-enc-unk'
	| 'hw-enc-na'
	| 'unk'
	| 'sw'
	| 'na';

export interface CodecBadgeInfo {
	kind: CodecBadgeKind;
	description: string;
	unsupported: boolean;
}

export function classifyCodecBadge(cap: CodecCap): CodecBadgeInfo {
	if (cap.encHw === 'hw' && cap.decHw === 'hw') {
		return {
			kind: 'hw',
			description: 'HW (req): MediaCapabilities reports power-efficient Encode + Decode (actual runtime engine undisclosed)',
			unsupported: false,
		};
	}
	if (cap.decHw === 'hw') {
		if (cap.encHw === 'unk') {
			return {
				kind: 'hw-dec-unk',
				description: 'Partial HW (Decode + Unconfirmed Encode): Power-efficient Decode confirmed; Encode accepted by WebCodecs prefer-hardware but power-efficiency is unconfirmed',
				unsupported: false,
			};
		}
		if (cap.encHw === 'na') {
			return {
				kind: 'hw-dec-na',
				description: cap.encSw
					? 'Partial HW (Decode only): Power-efficient Decode confirmed; HW-preferred Encode unsupported (software Encode available)'
					: 'Partial HW (Decode only): Power-efficient Decode confirmed; Encode unsupported for this profile',
				unsupported: false,
			};
		}
		return {
			kind: 'hw-dec',
			description: 'Partial HW (Decode / SW Encode): Power-efficient Decode confirmed; Encode reports software fallback',
			unsupported: false,
		};
	}
	if (cap.encHw === 'hw') {
		if (cap.decHw === 'unk') {
			return {
				kind: 'hw-enc-unk',
				description: 'Partial HW (Encode + Unconfirmed Decode): Power-efficient Encode confirmed; Decode accepted by WebCodecs prefer-hardware but power-efficiency is unconfirmed',
				unsupported: false,
			};
		}
		if (cap.decHw === 'na') {
			return {
				kind: 'hw-enc-na',
				description: cap.decSw
					? 'Partial HW (Encode only): Power-efficient Encode confirmed; HW-preferred Decode unsupported (software Decode available)'
					: 'Partial HW (Encode only): Power-efficient Encode confirmed; Decode unsupported for this profile',
				unsupported: false,
			};
		}
		return {
			kind: 'hw-enc',
			description: 'Partial HW (Encode / SW Decode): Power-efficient Encode confirmed; Decode reports software fallback',
			unsupported: false,
		};
	}
	if (cap.encHw === 'unk' || cap.decHw === 'unk') {
		return {
			kind: 'unk',
			description: 'Unknown HW: WebCodecs accepts prefer-hardware; MediaCapabilities power-efficiency unknown',
			unsupported: false,
		};
	}
	if (cap.encSw || cap.decSw || cap.encHw === 'sw' || cap.decHw === 'sw') {
		return {
			kind: 'sw',
			description: 'SW only: No power-efficient HW path reported; software fallback',
			unsupported: false,
		};
	}
	return {
		kind: 'na',
		description: 'Unsupported in this browser for the selected resolution/quality profile',
		unsupported: true,
	};
}

const TOTAL_CLIP_FRAMES = 60;
const TEST_WINDOW_FRAMES = 24;
const MAX_START_FRAME = TOTAL_CLIP_FRAMES - TEST_WINDOW_FRAMES;
const QUEUE_STALL_TIMEOUT_MS = 5000;
const METRIC_PROXY_MAX_WIDTH = 640;

let activeEncoder: VideoEncoder | null = null;
let activeDecoder: VideoDecoder | null = null;

function closeActiveCodecs(): void {
	if (activeEncoder) {
		const enc = activeEncoder;
		activeEncoder = null;
		try { if (enc.state !== 'closed') enc.close(); } catch {}
	}
	if (activeDecoder) {
		const dec = activeDecoder;
		activeDecoder = null;
		try { if (dec.state !== 'closed') dec.close(); } catch {}
	}
}

function closeBitmaps(bitmaps: Array<ImageBitmap | undefined | null>): void {
	for (const bmp of bitmaps) {
		try { bmp?.close(); } catch {}
	}
}

function getFullscreenElement(): Element | null {
	if (typeof document === 'undefined') return null;
	const doc = document as Document & {
		webkitFullscreenElement?: Element | null;
		mozFullScreenElement?: Element | null;
		msFullscreenElement?: Element | null;
	};
	return (
		document.fullscreenElement ||
		doc.webkitFullscreenElement ||
		doc.mozFullScreenElement ||
		doc.msFullscreenElement ||
		null
	);
}

function setSegmentedActive(btns: NodeListOf<HTMLButtonElement>, attr: string, value: string): void {
	btns.forEach((b) => {
		const active = b.getAttribute(attr) === value;
		b.classList.toggle('active', active);
		b.setAttribute('aria-pressed', active ? 'true' : 'false');
	});
}

function isMobileOrTabletDevice(): boolean {
	if (typeof window === 'undefined') return false;
	if (window.innerWidth <= 768) return true;
	const ua = navigator.userAgent || '';
	const isIpadDesktopUA = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
	const isTouchUa = navigator.maxTouchPoints > 1 && /Android|iPhone|iPad|iPod|Macintosh/i.test(ua);
	return isIpadDesktopUA || isTouchUa;
}

function turboColormap(t: number): [number, number, number] {
	if (t <= 0) return [15, 23, 42];
	if (t < 0.25) {
		const f = t / 0.25;
		return [Math.round(15 + f * (6 - 15)), Math.round(23 + f * (182 - 23)), Math.round(42 + f * (212 - 42))];
	}
	if (t < 0.5) {
		const f = (t - 0.25) / 0.25;
		return [Math.round(6 + f * (34 - 6)), Math.round(182 + f * (197 - 182)), Math.round(212 + f * (94 - 212))];
	}
	if (t < 0.75) {
		const f = (t - 0.5) / 0.25;
		return [Math.round(34 + f * (234 - 34)), Math.round(197 + f * (179 - 197)), Math.round(94 + f * (8 - 94))];
	}
	const f = Math.min(1, (t - 0.75) / 0.25);
	return [Math.round(234 + f * (239 - 234)), Math.round(179 + f * (68 - 179)), Math.round(8 + f * (68 - 8))];
}

function formatQualityTooltip(psnr: number, ssim: number, frameLabel?: string): string {
	const rmse = (255 * 10 ** (-psnr / 20)).toFixed(2);
	let grade = 'Visually Lossless';
	if (psnr < 30) grade = 'Heavy Compression Artifacts';
	else if (psnr < 38) grade = 'Standard Web Streaming';
	else if (psnr < 45) grade = 'High-Fidelity Broadcast';

	const prefix = frameLabel ? `${frameLabel}: ` : 'Average Quality: ';
	return `${prefix}${psnr.toFixed(1)} dB PSNR · ${ssim.toFixed(3)} SSIM (${grade}) - ${METRIC_PROXY_MAX_WIDTH} px metric proxy\n• Avg Pixel Deviation (RMSE): ±${rmse} / 255 levels\n• Decibel Scale: +3 dB cuts noise energy by 50% (2× cleaner); +6 dB cuts linear pixel error in half\n• Industry Standards: >45 dB Archive/Lossless | 38–45 dB High Fidelity | 30–37 dB Standard | <30 dB Artifacts`;
}

function computePsnrAndSsim(srcImgData: ImageData, decImgData: ImageData): FrameQuality {
	const sData = srcImgData.data;
	const dData = decImgData.data;
	const w = srcImgData.width;
	const h = srcImgData.height;

	let sumSqDiff = 0;
	let totalPixels = 0;

	const blockSize = 8;
	const c1 = (0.01 * 255) ** 2;
	const c2 = (0.03 * 255) ** 2;
	let sumSsim = 0;
	let numBlocks = 0;

	for (let by = 0; by < h; by += blockSize) {
		const blockH = Math.min(blockSize, h - by);
		for (let bx = 0; bx < w; bx += blockSize) {
			const blockW = Math.min(blockSize, w - bx);
			const blockCount = blockW * blockH;

			let sumX = 0;
			let sumY = 0;
			let sumSqX = 0;
			let sumSqY = 0;
			let sumXY = 0;

			for (let dy = 0; dy < blockH; dy++) {
				const rowOffset = ((by + dy) * w + bx) * 4;
				for (let dx = 0; dx < blockW; dx++) {
					const p = rowOffset + dx * 4;
					const sr = sData[p];
					const sg = sData[p + 1];
					const sb = sData[p + 2];
					const dr = dData[p];
					const dg = dData[p + 1];
					const db = dData[p + 2];

					const diffR = sr - dr;
					const diffG = sg - dg;
					const diffB = sb - db;
					sumSqDiff += diffR * diffR + diffG * diffG + diffB * diffB;
					totalPixels++;

					const xLum = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;
					const yLum = 0.2126 * dr + 0.7152 * dg + 0.0722 * db;

					sumX += xLum;
					sumY += yLum;
					sumSqX += xLum * xLum;
					sumSqY += yLum * yLum;
					sumXY += xLum * yLum;
				}
			}

			const muX = sumX / blockCount;
			const muY = sumY / blockCount;
			const varX = Math.max(0, sumSqX / blockCount - muX * muX);
			const varY = Math.max(0, sumSqY / blockCount - muY * muY);
			const covXY = sumXY / blockCount - muX * muY;

			const num = (2 * muX * muY + c1) * (2 * covXY + c2);
			const den = (muX * muX + muY * muY + c1) * (varX + varY + c2);
			sumSsim += den === 0 ? 1.0 : num / den;
			numBlocks++;
		}
	}

	const mse = totalPixels > 0 ? sumSqDiff / (totalPixels * 3) : 0;
	const psnr = mse === 0 ? 99.9 : Math.min(99.9, Math.round(10 * Math.log10((255 * 255) / mse) * 10) / 10);
	let ssim = numBlocks > 0 ? sumSsim / numBlocks : 1.0;
	ssim = Math.max(0, Math.min(1.0, Math.round(ssim * 1000) / 1000));
	return { psnr, ssim };
}

function drawSmpteScene(
	ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
	w: number,
	h: number,
	frameIdx: number,
	totalFrames: number
) {
	const topColors = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
	const numTop = topColors.length;
	const barWidth = w / numTop;
	const barHeight = Math.round(h * 0.65);
	const shiftLeft = (frameIdx / totalFrames) * (w * 0.35);
	for (let i = -numTop; i < numTop * 2; i++) {
		const bx = i * barWidth - (shiftLeft % w);
		if (bx + barWidth > 0 && bx < w) {
			const cIndex = ((i % numTop) + numTop) % numTop;
			ctx.fillStyle = topColors[cIndex];
			ctx.fillRect(Math.floor(bx), 0, Math.ceil(barWidth) + 1, barHeight);
		}
	}

	const castColors = ['#0000c0', '#131313', '#c000c0', '#131313', '#00c0c0', '#131313', '#c0c0c0'];
	const castY = barHeight;
	const castHeight = Math.round(h * 0.1);
	for (let i = 0; i < castColors.length; i++) {
		ctx.fillStyle = castColors[i];
		ctx.fillRect(i * barWidth, castY, Math.ceil(barWidth), castHeight);
	}

	const sweepProgress = frameIdx / Math.max(1, totalFrames - 1);
	const sweepX = sweepProgress * (w - 20);
	ctx.fillStyle = '#f97316';
	ctx.fillRect(sweepX, castY, 18, castHeight);

	const botColors = ['#00214c', '#ffffff', '#32006a', '#05070d', '#141824', '#00a3c4', '#f97316', '#dc2626'];
	const numBot = botColors.length;
	const botW = w / numBot;
	const botY = castY + castHeight;
	const botHeight = h - botY;
	const shiftRight = (frameIdx / totalFrames) * (w * 0.35);
	for (let i = -numBot; i < numBot * 2; i++) {
		const bx = i * botW + (shiftRight % w);
		if (bx + botW > 0 && bx < w) {
			const cIndex = ((i % numBot) + numBot) % numBot;
			ctx.fillStyle = botColors[cIndex];
			ctx.fillRect(Math.floor(bx), botY, Math.ceil(botW) + 1, botHeight);
		}
	}
}

let codecGlobalListenersBound = false;
let openCodecModalFn: ((defaultPipeline?: 'loopback' | 'encode' | 'decode') => void) | null = null;

export function openCodecStudio(
	pipeline: 'loopback' | 'encode' | 'decode' = 'loopback',
	options: CodecStudioOptions = {}
): void {
	initCodecStudio(options);
	openCodecModalFn?.(pipeline);
}

export function initCodecStudio(options: CodecStudioOptions = {}): void {
	const codecModal = document.getElementById('codec-applet-modal');
	if (!codecModal || codecModal.dataset.bound === '1') return;
	codecModal.dataset.bound = '1';

	const codecCloseBtn = document.getElementById('codec-applet-close-btn') as HTMLElement | null;
	const codecBackdrop = document.getElementById('codec-applet-backdrop');

	const runBtn = document.getElementById('codec-run-btn') as HTMLButtonElement | null;
	const statusBar = document.getElementById('codec-status-bar');
	const statusText = document.getElementById('codec-status-text');
	const capHelpBtn = document.getElementById('codec-cap-help-btn') as HTMLButtonElement | null;
	const capPopover = document.getElementById('codec-cap-popover');
	const srcVideo = document.getElementById('codec-video-source') as HTMLVideoElement | null;
	const srcCanvas = document.getElementById('codec-canvas-source') as HTMLCanvasElement | null;
	const decCanvas = document.getElementById('codec-canvas-decoded') as HTMLCanvasElement | null;
	const decPlaceholder = document.getElementById('codec-canvas-placeholder');

	const metricEncFps = document.getElementById('codec-metric-enc-fps');
	const metricDecFps = document.getElementById('codec-metric-dec-fps');
	const metricQuality = document.getElementById('codec-metric-quality');
	const metricRatio = document.getElementById('codec-metric-ratio');

	const viewModeBtns = document.querySelectorAll<HTMLButtonElement>('.codec-view-btn');
	let currentViewMode: 'normal' | 'diff' | 'heatmap' = 'normal';

	const sparklineCanvas = document.getElementById('codec-sparkline-canvas') as HTMLCanvasElement | null;
	const sparklineTooltip = document.getElementById('codec-sparkline-tooltip');
	let sparklineChunks: Array<{ type: 'key' | 'delta'; size: number; timestamp: number }> = [];

	const customFileInput = document.getElementById('codec-custom-file-input') as HTMLInputElement | null;
	let customVideoUrl: string | null = null;
	let customClipMetaAbort: AbortController | null = null;
	let customFileName = '';

	let frameQualityMetrics: FrameQuality[] = [];
	let avgPsnr = 0;
	let avgSsim = 0;

	const codecCapabilities: Record<string, CodecCap> = {
		avc: { encSupported: false, encHw: 'na', encSw: false, decSupported: false, decHw: 'na', decSw: false },
		vp9: { encSupported: false, encHw: 'na', encSw: false, decSupported: false, decHw: 'na', decSw: false },
		hevc: { encSupported: false, encHw: 'na', encSw: false, decSupported: false, decHw: 'na', decSw: false },
		av1: { encSupported: false, encHw: 'na', encSw: false, decSupported: false, decHw: 'na', decSw: false },
	};
	let capabilityProbed = false;
	let lastProbeKey = '';
	let activeProbeId = 0;

	const playBtn = document.getElementById('codec-play-btn');
	const prevFrameBtn = document.getElementById('codec-prev-frame-btn');
	const nextFrameBtn = document.getElementById('codec-next-frame-btn');
	const frameReadout = document.getElementById('codec-frame-readout');
	const iconPlay = document.getElementById('codec-icon-play');
	const iconPause = document.getElementById('codec-icon-pause');
	const rangeBadge = document.getElementById('codec-range-badge');
	const rangeBadgeText = document.getElementById('codec-range-badge-text');

	function positionCapPopover() {
		if (!capPopover || capPopover.classList.contains('hidden')) return;
		capPopover.style.transform = '';
		const rect = capPopover.getBoundingClientRect();
		const dialogRect = document.getElementById('codec-applet-dialog')?.getBoundingClientRect();
		const minLeft = Math.max(8, (dialogRect?.left ?? 0) + 8);
		const maxRight = Math.min(window.innerWidth - 8, (dialogRect?.right ?? window.innerWidth) - 8);
		let shiftX = 0;
		if (rect.right > maxRight) shiftX -= rect.right - maxRight;
		if (rect.left + shiftX < minLeft) shiftX += minLeft - (rect.left + shiftX);
		if (shiftX !== 0) capPopover.style.transform = `translateX(${Math.round(shiftX)}px)`;
	}

	function setCapPopoverOpen(open: boolean) {
		if (!capPopover || !capHelpBtn) return;
		capPopover.classList.toggle('hidden', !open);
		capHelpBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
		if (open) {
			positionCapPopover();
		} else {
			capPopover.style.transform = '';
		}
	}

	function setStatusBanner(tone: 'hidden' | 'warn' | 'success', content: string, isHtml = false) {
		if (!statusBar || !statusText) return;
		if (tone === 'hidden' || !content) {
			statusBar.classList.add('hidden');
			statusBar.removeAttribute('data-tone');
			statusText.textContent = '';
			statusText.style.color = '';
			return;
		}
		statusBar.classList.remove('hidden');
		statusBar.setAttribute('data-tone', tone);
		statusText.style.color = '';
		if (isHtml) statusText.innerHTML = content;
		else statusText.textContent = content;
	}

	function setRunSummary(text: string, tone: 'neutral' | 'success' = 'neutral', title?: string) {
		if (rangeBadgeText) rangeBadgeText.textContent = text;
		if (rangeBadge) {
			if (tone === 'success') rangeBadge.setAttribute('data-tone', 'success');
			else rangeBadge.removeAttribute('data-tone');
			if (title !== undefined) rangeBadge.title = title;
		}
	}

	let lastRunSummary = '';
	let lastRunSummaryTitle = '';
	let lastEncFpsHtml = '';
	let lastDecFpsHtml = '';
	let customClipScaleNote = '';
	let sparklineCssW = 480;
	let sparklineCssH = 16;

	function syncSparklineSize() {
		if (!sparklineCanvas) return;
		const rect = sparklineCanvas.getBoundingClientRect();
		if (rect.width > 0) sparklineCssW = rect.width;
		if (rect.height > 0) sparklineCssH = rect.height;
	}

	let sparklineResizeRaf = 0;
	if (sparklineCanvas && typeof ResizeObserver !== 'undefined') {
		const sparklineRo = new ResizeObserver((entries) => {
			const entry = entries[0];
			if (!entry) return;
			const cr = entry.contentRect;
			if (cr.width > 0) sparklineCssW = cr.width;
			if (cr.height > 0) sparklineCssH = cr.height;
			if (!sparklineResizeRaf) {
				sparklineResizeRaf = requestAnimationFrame(() => {
					sparklineResizeRaf = 0;
					drawGopSparkline();
				});
			}
		});
		sparklineRo.observe(sparklineCanvas);
	}

	const codecThemeObserver = new MutationObserver((mutations) => {
		for (const m of mutations) {
			if (m.type === 'attributes' && m.attributeName === 'data-theme') {
				if (codecModal && !codecModal.classList.contains('hidden')) {
					drawGopSparkline();
				}
				break;
			}
		}
	});
	codecThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

	capHelpBtn?.addEventListener('click', (e) => {
		e.stopPropagation();
		setCapPopoverOpen(capPopover?.classList.contains('hidden') ?? false);
	});
	capPopover?.addEventListener('click', (e) => {
		e.stopPropagation();
	});
	document.addEventListener('click', () => {
		if (capPopover && !capPopover.classList.contains('hidden')) setCapPopoverOpen(false);
	});
	window.addEventListener('resize', positionCapPopover, { passive: true });
	const trackBar = document.getElementById('codec-track-bar');
	const rangeWindow = document.getElementById('codec-range-window');
	const playhead = document.getElementById('codec-playhead');

	let rangeStartFrame = 0;
	let currentFrameIdx = 0;
	let isPlaying = false;
	let playbackRaf: number | null = null;
	let videoFrameCallbackId: number | null = null;
	let playbackToken = 0;
	let sourceBitmaps: ImageBitmap[] = [];
	let decodedBitmaps: ImageBitmap[] = [];
	let sourceSceneLoaded = '';
	let sourceStartFrameLoaded = -1;
	let decodedSceneLoaded = '';
	let decodedStartFrameLoaded = -1;
	let processedStartFrameLoaded = -1;
	let activeRunId = 0;

	const pipelineSegBtns = document.querySelectorAll<HTMLButtonElement>('#pipeline-selector .codec-seg-btn');
	const codecSegBtns = document.querySelectorAll<HTMLButtonElement>('#codec-selector .codec-seg-btn');
	const engineSegBtns = document.querySelectorAll<HTMLButtonElement>('#engine-selector .codec-seg-btn');
	const qualitySegBtns = document.querySelectorAll<HTMLButtonElement>('#quality-selector .codec-seg-btn');
	const sceneSegBtns = document.querySelectorAll<HTMLButtonElement>('#scene-selector .codec-seg-btn');

	let selectedPipeline: 'loopback' | 'encode' | 'decode' = 'loopback';
	let selectedCodec: 'avc' | 'vp9' | 'av1' | 'hevc' = 'avc';
	let selectedMode: 'prefer-hardware' | 'prefer-software' = 'prefer-hardware';
	let selectedQuality: 'high' | 'med' | 'low' = 'med';
	let selectedScene: '4k' | '1080p' | 'smpte' | 'custom' = '1080p';
	let isRunning = false;

	const videoBlobCache: Record<string, string> = {};
	const blobFetchControllers: Record<string, AbortController> = {};
	const blobInFlight: Record<string, Promise<string> | undefined> = {};

	function abortBlobFetches(exceptScene?: string) {
		for (const key of Object.keys(blobFetchControllers)) {
			if (key === exceptScene) continue;
			try { blobFetchControllers[key].abort(); } catch {}
			delete blobFetchControllers[key];
			delete blobInFlight[key];
		}
	}

	function revokeNonActiveSceneBlobs(activeScene?: string) {
		for (const key of Object.keys(videoBlobCache)) {
			if (key === activeScene) continue;
			const url = videoBlobCache[key];
			if (srcVideo && (srcVideo.src === url || srcVideo.currentSrc === url)) {
				srcVideo.pause();
				srcVideo.removeAttribute('src');
			}
			try { URL.revokeObjectURL(url); } catch {}
			delete videoBlobCache[key];
		}
	}

	function clearVideoBlobCache() {
		abortBlobFetches();
		revokeNonActiveSceneBlobs(undefined);
	}

	async function getBlobUrlForScene(scene: '4k' | '1080p'): Promise<string> {
		if (videoBlobCache[scene]) return videoBlobCache[scene];
		const existing = blobInFlight[scene];
		if (existing) return existing;

		const target = scene === '4k' ? '/media/dog_4k.mp4' : '/media/charge_1080p.mp4';
		const controller = new AbortController();
		blobFetchControllers[scene] = controller;

		const promise = (async () => {
			try {
				const res = await fetch(target, { signal: controller.signal });
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const blob = await res.blob();
				if (controller.signal.aborted) return '';
				const url = URL.createObjectURL(blob);
				if (controller.signal.aborted) {
					try { URL.revokeObjectURL(url); } catch {}
					return '';
				}
				videoBlobCache[scene] = url;
				return url;
			} catch (err: any) {
				if (controller.signal.aborted || err?.name === 'AbortError') return '';
				return target;
			} finally {
				if (blobFetchControllers[scene] === controller) {
					delete blobFetchControllers[scene];
					delete blobInFlight[scene];
				}
			}
		})();

		blobInFlight[scene] = promise;
		return promise;
	}

	function setVideoDirectSrc(url: string) {
		if (!srcVideo) return;
		if (srcVideo.firstChild) srcVideo.replaceChildren();
		srcVideo.src = url;
		srcVideo.load();
	}

	async function loadVideoForScene(scene: '4k' | '1080p', preferBlob = false) {
		if (!srcVideo) return;
		const targetMp4 = scene === '4k' ? '/media/dog_4k.mp4' : '/media/charge_1080p.mp4';

		if (preferBlob) {
			const blobUrl = await getBlobUrlForScene(scene);
			if (!blobUrl || selectedScene !== scene) return;
			if (srcVideo.src !== blobUrl) {
				setVideoDirectSrc(blobUrl);
			}
			return;
		}

		if (videoBlobCache[scene]) {
			if (srcVideo.src !== videoBlobCache[scene]) {
				setVideoDirectSrc(videoBlobCache[scene]);
			}
			return;
		}

		const activeSrc = srcVideo.querySelector('source')?.getAttribute('src') || srcVideo.currentSrc || srcVideo.src || '';
		const matches = scene === '4k' ? activeSrc.includes('dog_4k') : activeSrc.includes('charge_1080p');
		if (!matches || srcVideo.src.startsWith('blob:')) {
			setVideoDirectSrc(targetMp4);
		} else if (srcVideo.readyState === 0 && srcVideo.networkState === HTMLMediaElement.NETWORK_EMPTY) {
			srcVideo.load();
		}
	}

	async function ensureVideoReady() {
		if (!srcVideo) throw new Error('Video element unavailable');
		if (srcVideo.error) {
			throw new Error(`Video failed to load (media error code ${srcVideo.error.code})`);
		}
		if (srcVideo.readyState >= 3) return;
		await new Promise<void>((resolve, reject) => {
			if (!srcVideo) {
				reject(new Error('Video element unavailable'));
				return;
			}
			if (srcVideo.error) {
				reject(new Error(`Video failed to load (media error code ${srcVideo.error.code})`));
				return;
			}
			if (srcVideo.readyState >= 3) {
				resolve();
				return;
			}
			let settled = false;
			let timer = 0;
			const cleanup = () => {
				window.clearTimeout(timer);
				srcVideo.removeEventListener('canplay', onReady);
				srcVideo.removeEventListener('canplaythrough', onReady);
				srcVideo.removeEventListener('error', onError);
			};
			const onReady = () => {
				if (settled || srcVideo.readyState < 3) return;
				settled = true;
				cleanup();
				resolve();
			};
			const onError = () => {
				if (settled) return;
				settled = true;
				cleanup();
				const code = srcVideo.error?.code;
				reject(new Error(code ? `Video failed to load (media error code ${code})` : 'Video failed to load'));
			};
			srcVideo.addEventListener('canplay', onReady);
			srcVideo.addEventListener('canplaythrough', onReady);
			srcVideo.addEventListener('error', onError);
			timer = window.setTimeout(() => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(new Error('Timed out waiting for video frame data'));
			}, 5000);
		});
	}

	async function ensureSourceFrames(
		is4k: boolean,
		width: number,
		height: number,
		runId: number,
		expectedScene: '4k' | '1080p' | 'smpte' | 'custom',
		expectedStartFrame: number
	): Promise<ImageBitmap[]> {
		if (expectedScene === 'smpte') {
			sourceSceneLoaded = 'smpte';
			sourceStartFrameLoaded = expectedStartFrame;
			return [];
		}

		if (
			sourceBitmaps.length === TEST_WINDOW_FRAMES &&
			sourceBitmaps.every((b) => !!b) &&
			sourceSceneLoaded === expectedScene &&
			sourceStartFrameLoaded === expectedStartFrame
		) {
			return sourceBitmaps;
		}

		closeBitmaps(sourceBitmaps);
		sourceBitmaps = [];
		sourceSceneLoaded = '';
		sourceStartFrameLoaded = -1;
		if (!srcVideo) return [];

		srcVideo.classList.remove('hidden');
		if (srcCanvas) srcCanvas.classList.add('hidden');

		const sceneLabel =
			expectedScene === 'custom'
				? customFileName || 'Custom clip'
				: expectedScene === '4k'
					? '4K UHD'
					: '1080p';
		setRunSummary(`Buffering ${sceneLabel}…`, 'neutral', `Buffering ${sceneLabel} master...`);

		if (expectedScene !== 'custom') {
			await loadVideoForScene(expectedScene === '4k' ? '4k' : '1080p', true);
		}
		if (runId !== activeRunId) return [];
		await ensureVideoReady();
		if (runId !== activeRunId) return [];
		srcVideo.pause();

		const extractCanvas =
			typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
		extractCanvas.width = width;
		extractCanvas.height = height;
		const extractCtx = extractCanvas.getContext('2d')!;

		const localBitmaps: ImageBitmap[] = [];
		let completedAll = true;
		for (let i = 0; i < TEST_WINDOW_FRAMES; i++) {
			if (runId !== activeRunId) {
				completedAll = false;
				break;
			}
			if (i % 6 === 0 || i === TEST_WINDOW_FRAMES - 1) {
				setRunSummary(`Extracting ${i + 1}/${TEST_WINDOW_FRAMES}…`, 'neutral', `Extracting ${expectedScene.toUpperCase()} frames (${i + 1}/${TEST_WINDOW_FRAMES})...`);
			}
			const globalFrame = expectedStartFrame + i;
			const rawTime = (globalFrame + 0.5) / 24;
			const targetTime =
				Number.isFinite(srcVideo.duration) && srcVideo.duration > 0
					? Math.min(rawTime, Math.max(0, srcVideo.duration - 0.02))
					: rawTime;

			await new Promise<void>((resolve) => {
				let resolved = false;
				let fallbackTimer = 0;
				const finish = () => {
					if (resolved) return;
					resolved = true;
					window.clearTimeout(fallbackTimer);
					srcVideo.removeEventListener('seeked', onSeeked);
					resolve();
				};
				const onSeeked = () => {
					requestAnimationFrame(() => requestAnimationFrame(finish));
				};
				if (Math.abs(srcVideo.currentTime - targetTime) < 0.005) {
					requestAnimationFrame(() => requestAnimationFrame(finish));
					return;
				}
				srcVideo.addEventListener('seeked', onSeeked, { once: true });
				srcVideo.currentTime = targetTime;
				fallbackTimer = window.setTimeout(finish, is4k ? 400 : 250);
			});

			if (runId !== activeRunId) {
				completedAll = false;
				break;
			}
			extractCtx.drawImage(srcVideo, 0, 0, width, height);
			const bmp = await createImageBitmap(extractCanvas);
			if (runId !== activeRunId) {
				try { bmp.close(); } catch {}
				completedAll = false;
				break;
			}
			localBitmaps.push(bmp);
		}

		if (completedAll && runId === activeRunId && localBitmaps.length === TEST_WINDOW_FRAMES) {
			sourceBitmaps = localBitmaps;
			sourceSceneLoaded = expectedScene;
			sourceStartFrameLoaded = expectedStartFrame;
			return sourceBitmaps;
		}
		closeBitmaps(localBitmaps);
		return [];
	}

	function getInputFileSize(): string {
		if (selectedScene === 'smpte') return 'Procedural';
		if (selectedScene === 'custom') {
			if (customFileInput?.files?.[0]) {
				const mb = (customFileInput.files[0].size / (1024 * 1024)).toFixed(1);
				return `${mb} MB (Local)`;
			}
			return 'Custom (Local)';
		}
		return selectedScene === '4k' ? '17.2 MB' : '2.8 MB';
	}

	// --- Maximize / Fullscreen ---
	const minBtn = document.getElementById('codec-applet-min-btn');
	const maxBtn = document.getElementById('codec-applet-maximize-btn');
	const iconMax = document.getElementById('codec-icon-maximize');
	const iconRestore = document.getElementById('codec-icon-restore');

	let codecNativeFsActive = false;

	function updateMaximizeUi(maximized: boolean) {
		codecModal?.classList.toggle('is-maximized', maximized);
		iconMax?.classList.toggle('hidden', maximized);
		iconRestore?.classList.toggle('hidden', !maximized);
		if (maxBtn) {
			maxBtn.title = maximized ? 'Restore window size' : 'Maximize to Fullscreen (Recommended)';
			maxBtn.setAttribute('aria-label', maxBtn.title);
		}
	}

	async function toggleMaximize() {
		if (!codecModal) return;
		const currentlyMaximized = !!getFullscreenElement() || codecModal.classList.contains('is-maximized');
		const target = !currentlyMaximized;
		if (target) {
			updateMaximizeUi(true);
			const entered = await requestElementFullscreen(codecModal);
			if (entered && codecModal.classList.contains('hidden')) {
				await exitAnyFullscreen(codecModal);
			}
		} else {
			codecNativeFsActive = false;
			void exitAnyFullscreen(codecModal);
			updateMaximizeUi(false);
		}
	}

	maxBtn?.addEventListener('click', toggleMaximize);
	minBtn?.addEventListener('click', closeCodecModal);

	// --- Synchronized Pixel Loupe ---
	const loupeSrc = document.getElementById('codec-loupe-src');
	const loupeDec = document.getElementById('codec-loupe-dec');
	const loupeCanvasSrc = document.getElementById('codec-loupe-canvas-src') as HTMLCanvasElement | null;
	const loupeCanvasDec = document.getElementById('codec-loupe-canvas-dec') as HTMLCanvasElement | null;
	const wrapSrc = document.getElementById('codec-wrap-src');
	const wrapDec = document.getElementById('codec-wrap-dec');
	const previewGrid = document.querySelector('.codec-preview-grid') as HTMLElement | null;
	const zoomBtns = document.querySelectorAll<HTMLButtonElement>('.codec-zoom-btn');
	const pinBtn = document.getElementById('codec-pin-btn');
	const pillSrc = document.getElementById('codec-pill-src');
	const pillDec = document.getElementById('codec-pill-dec');

	let currentZoom = 2;
	const ZOOM_LEVELS = [1, 2, 4, 8];
	let isLoupePinned = false;
	let pinnedNormX = 0.5;
	let pinnedNormY = 0.5;
	let lastNormX: number | null = null;
	let lastNormY: number | null = null;
	let isPointerOver = false;
	let touchStartPos: { x: number; y: number } | null = null;
	let touchDragMoved = false;
	let suppressNextClickFromTouch = false;
	let suppressClickResetTimer: number | null = null;

	function updateLoupePills() {
		if (pillSrc) pillSrc.textContent = 'RAW';
		if (pillDec) {
			const pipeStr = selectedMode === 'prefer-hardware' ? 'HW (req)' : 'CPU';
			pillDec.textContent = currentViewMode === 'normal' ? pipeStr : currentViewMode === 'diff' ? 'Diff' : 'Heatmap';
		}
	}

	function setLoupeZoom(targetZoom: number) {
		if (!ZOOM_LEVELS.includes(targetZoom)) return;
		currentZoom = targetZoom;
		setSegmentedActive(zoomBtns, 'data-zoom', String(currentZoom));
		updateLoupePills();
		if (isLoupePinned || isPointerOver) {
			updateLoupe(isLoupePinned ? pinnedNormX : (lastNormX ?? 0.5), isLoupePinned ? pinnedNormY : (lastNormY ?? 0.5));
		}
	}

	function stepLoupeZoom(direction: 'in' | 'out') {
		const curIdx = ZOOM_LEVELS.indexOf(currentZoom);
		if (curIdx === -1) return;
		if (direction === 'in' && curIdx < ZOOM_LEVELS.length - 1) setLoupeZoom(ZOOM_LEVELS[curIdx + 1]);
		else if (direction === 'out' && curIdx > 0) setLoupeZoom(ZOOM_LEVELS[curIdx - 1]);
	}

	zoomBtns.forEach((btn) => {
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			setLoupeZoom(parseInt(btn.getAttribute('data-zoom') || '2', 10));
		});
	});

	let wheelAccumulator = 0;
	let wheelDecayTimer: number | null = null;

	function handleLoupeWheel(e: WheelEvent) {
		e.preventDefault();
		e.stopPropagation();
		if (wheelDecayTimer !== null) window.clearTimeout(wheelDecayTimer);
		wheelDecayTimer = window.setTimeout(() => {
			wheelAccumulator = 0;
			wheelDecayTimer = null;
		}, 200);

		let delta = e.deltaY;
		if (e.deltaMode === 1) delta *= 30;
		else if (e.deltaMode === 2) delta *= 300;
		if ((wheelAccumulator > 0 && delta < 0) || (wheelAccumulator < 0 && delta > 0)) wheelAccumulator = 0;
		wheelAccumulator += delta;

		if (wheelAccumulator <= -35) {
			stepLoupeZoom('in');
			wheelAccumulator = 0;
		} else if (wheelAccumulator >= 35) {
			stepLoupeZoom('out');
			wheelAccumulator = 0;
		}

		const targetWrap = (e.target as HTMLElement)?.closest?.('.codec-canvas-wrap') as HTMLElement | null;
		if (targetWrap && !isLoupePinned) {
			const media = getMediaDimsForWrap(targetWrap);
			const mediaRect = getContainedMediaRect(targetWrap, media.w, media.h);
			const normX = mediaRect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - mediaRect.left) / mediaRect.width)) : 0.5;
			const normY = mediaRect.height > 0 ? Math.max(0, Math.min(1, (e.clientY - mediaRect.top) / mediaRect.height)) : 0.5;
			lastNormX = normX;
			lastNormY = normY;
			isPointerOver = true;
			showLoupe();
			updateLoupe(normX, normY);
		}
	}

	function setLoupePinned(pinned: boolean, normX?: number, normY?: number) {
		isLoupePinned = pinned;
		if (pinned && normX !== undefined && normY !== undefined) {
			pinnedNormX = normX;
			pinnedNormY = normY;
			lastNormX = normX;
			lastNormY = normY;
		}
		if (pinBtn) {
			pinBtn.classList.toggle('active', pinned);
			pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
			pinBtn.title = pinned ? 'Unpin magnifier (P)' : 'Pin magnifier (P) at cursor location';
		}
		if (pinned) {
			showLoupe();
			updateLoupe(pinnedNormX, pinnedNormY);
		} else if (!isPointerOver) {
			hideLoupe();
		}
	}

	pinBtn?.addEventListener('click', (e) => {
		e.stopPropagation();
		if (isLoupePinned) setLoupePinned(false);
		else setLoupePinned(true, lastNormX ?? 0.5, lastNormY ?? 0.5);
	});

	function showLoupe() {
		loupeSrc?.classList.remove('hidden');
		loupeDec?.classList.remove('hidden');
	}

	function hideLoupe() {
		if (isLoupePinned) return;
		loupeSrc?.classList.add('hidden');
		loupeDec?.classList.add('hidden');
		lastNormX = null;
		lastNormY = null;
	}

	function forceHideLoupe() {
		setLoupePinned(false);
		isPointerOver = false;
		loupeSrc?.classList.add('hidden');
		loupeDec?.classList.add('hidden');
		lastNormX = null;
		lastNormY = null;
	}

	function positionLoupe(loupe: HTMLElement, clientX: number, clientY: number, wrap: HTMLElement) {
		const wrapRect = wrap.getBoundingClientRect();
		const loupeW = loupe.offsetWidth || 140;
		const loupeH = loupe.offsetHeight || 140;
		const margin = 12;

		let left = clientX - wrapRect.left - loupeW / 2;
		let top = clientY - wrapRect.top - loupeH - 18;
		if (top < margin) top = clientY - wrapRect.top + 22;
		if (top + loupeH > wrapRect.height - margin) top = wrapRect.height - margin - loupeH;
		if (left < margin) left = margin;
		else if (left + loupeW > wrapRect.width - margin) left = wrapRect.width - margin - loupeW;

		loupe.style.left = `${Math.round(left)}px`;
		loupe.style.top = `${Math.round(top)}px`;
	}

	function getActiveSourceMedia(): { el: HTMLCanvasElement | HTMLVideoElement; w: number; h: number } {
		const isSrcCanvasActive =
			selectedScene === 'smpte' ||
			(sourceBitmaps.length === TEST_WINDOW_FRAMES && !!sourceBitmaps[0] && !!srcCanvas && !srcCanvas.classList.contains('hidden'));
		const el: HTMLCanvasElement | HTMLVideoElement = isSrcCanvasActive ? srcCanvas! : srcVideo || srcCanvas!;
		const w =
			el instanceof HTMLVideoElement
				? el.videoWidth || (selectedScene === '4k' ? 3840 : 1920)
				: el.width;
		const h =
			el instanceof HTMLVideoElement
				? el.videoHeight || (selectedScene === '4k' ? 2160 : 1080)
				: el.height;
		return { el, w, h };
	}

	function getMediaDimsForWrap(wrap: HTMLElement): { w: number; h: number } {
		if (wrap === wrapDec && decCanvas && decCanvas.width > 0 && decCanvas.height > 0) {
			return { w: decCanvas.width, h: decCanvas.height };
		}
		const src = getActiveSourceMedia();
		return { w: src.w, h: src.h };
	}

	function getContainedMediaRect(
		wrap: HTMLElement,
		mediaW: number,
		mediaH: number
	): { left: number; top: number; width: number; height: number } {
		const wrapRect = wrap.getBoundingClientRect();
		if (!wrapRect.width || !wrapRect.height || !mediaW || !mediaH) {
			return { left: wrapRect.left, top: wrapRect.top, width: wrapRect.width, height: wrapRect.height };
		}
		const mediaAspect = mediaW / mediaH;
		const wrapAspect = wrapRect.width / wrapRect.height;
		let width = wrapRect.width;
		let height = wrapRect.height;
		let offsetX = 0;
		let offsetY = 0;
		if (mediaAspect > wrapAspect) {
			height = wrapRect.width / mediaAspect;
			offsetY = (wrapRect.height - height) / 2;
		} else {
			width = wrapRect.height * mediaAspect;
			offsetX = (wrapRect.width - width) / 2;
		}
		return { left: wrapRect.left + offsetX, top: wrapRect.top + offsetY, width, height };
	}

	function updateLoupe(normX: number, normY: number) {
		if (!wrapSrc || !wrapDec || !loupeCanvasSrc || !loupeCanvasDec) return;
		const ctxSrc = loupeCanvasSrc.getContext('2d');
		const ctxDec = loupeCanvasDec.getContext('2d');
		if (!ctxSrc || !ctxDec) return;

		ctxSrc.imageSmoothingEnabled = false;
		ctxDec.imageSmoothingEnabled = false;

		const { el: activeSrcEl, w: srcW, h: srcH } = getActiveSourceMedia();

		const baseCropW = Math.max(1, Math.min(srcW, Math.round(160 / currentZoom)));
		const baseCropH = Math.max(1, Math.min(srcH, Math.round(160 / currentZoom)));
		const sx = Math.max(0, Math.min(srcW - baseCropW, Math.round(normX * srcW) - Math.floor(baseCropW / 2)));
		const sy = Math.max(0, Math.min(srcH - baseCropH, Math.round(normY * srcH) - Math.floor(baseCropH / 2)));

		try {
			ctxSrc.clearRect(0, 0, 160, 160);
			ctxSrc.drawImage(activeSrcEl, sx, sy, baseCropW, baseCropH, 0, 0, 160, 160);
		} catch {}

		const decW = decCanvas?.width || srcW;
		const decH = decCanvas?.height || srcH;
		if (decCanvas) {
			// Scale crop proportionally when source master & decoded raster dimensions differ (e.g., 4K video vs 1080p mobile decode)
			const decCropW = Math.max(1, Math.min(decW, Math.round(baseCropW * (decW / Math.max(1, srcW)))));
			const decCropH = Math.max(1, Math.min(decH, Math.round(baseCropH * (decH / Math.max(1, srcH)))));
			const decSx = Math.max(0, Math.min(decW - decCropW, Math.round(normX * decW) - Math.floor(decCropW / 2)));
			const decSy = Math.max(0, Math.min(decH - decCropH, Math.round(normY * decH) - Math.floor(decCropH / 2)));
			try {
				ctxDec.clearRect(0, 0, 160, 160);
				ctxDec.drawImage(decCanvas, decSx, decSy, decCropW, decCropH, 0, 0, 160, 160);
			} catch {}
		}

		const srcRect = getContainedMediaRect(wrapSrc, srcW, srcH);
		if (loupeSrc) positionLoupe(loupeSrc, srcRect.left + normX * srcRect.width, srcRect.top + normY * srcRect.height, wrapSrc);
		const decRect = getContainedMediaRect(wrapDec, decW, decH);
		if (loupeDec) positionLoupe(loupeDec, decRect.left + normX * decRect.width, decRect.top + normY * decRect.height, wrapDec);
	}

	function handleFramePointer(e: PointerEvent, wrap: HTMLElement) {
		if (isLoupePinned) return;
		const media = getMediaDimsForWrap(wrap);
		const mediaRect = getContainedMediaRect(wrap, media.w, media.h);
		const normX = mediaRect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - mediaRect.left) / mediaRect.width)) : 0.5;
		const normY = mediaRect.height > 0 ? Math.max(0, Math.min(1, (e.clientY - mediaRect.top) / mediaRect.height)) : 0.5;
		lastNormX = normX;
		lastNormY = normY;
		isPointerOver = true;
		showLoupe();
		updateLoupe(normX, normY);
	}

	function handleFrameClick(e: MouseEvent, wrap: HTMLElement) {
		if (suppressNextClickFromTouch) {
			suppressNextClickFromTouch = false;
			if (suppressClickResetTimer !== null) {
				window.clearTimeout(suppressClickResetTimer);
				suppressClickResetTimer = null;
			}
			return;
		}
		if (isLoupePinned) {
			setLoupePinned(false);
			return;
		}
		const media = getMediaDimsForWrap(wrap);
		const mediaRect = getContainedMediaRect(wrap, media.w, media.h);
		const normX = mediaRect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - mediaRect.left) / mediaRect.width)) : 0.5;
		const normY = mediaRect.height > 0 ? Math.max(0, Math.min(1, (e.clientY - mediaRect.top) / mediaRect.height)) : 0.5;
		setLoupePinned(true, normX, normY);
	}

	function attachLoupeEvents(wrap: HTMLElement) {
		wrap.addEventListener('pointerenter', (e) => {
			if (e.pointerType === 'touch') return;
			isPointerOver = true;
			handleFramePointer(e, wrap);
		});
		wrap.addEventListener('pointermove', (e) => {
			if (e.pointerType === 'touch' && touchStartPos) {
				const dx = e.clientX - touchStartPos.x;
				const dy = e.clientY - touchStartPos.y;
				if (dx * dx + dy * dy > 36) touchDragMoved = true;
			}
			handleFramePointer(e, wrap);
		});
		wrap.addEventListener('pointerdown', (e) => {
			if (e.pointerType === 'touch') {
				touchStartPos = { x: e.clientX, y: e.clientY };
				touchDragMoved = false;
				try { wrap.setPointerCapture(e.pointerId); } catch {}
				handleFramePointer(e, wrap);
			}
		});
		wrap.addEventListener('pointerup', (e) => {
			if (e.pointerType === 'touch') {
				try { wrap.releasePointerCapture(e.pointerId); } catch {}
				if (touchDragMoved) {
					suppressNextClickFromTouch = true;
					if (suppressClickResetTimer !== null) window.clearTimeout(suppressClickResetTimer);
					suppressClickResetTimer = window.setTimeout(() => {
						suppressNextClickFromTouch = false;
						suppressClickResetTimer = null;
					}, 400);
				}
				touchStartPos = null;
				touchDragMoved = false;
				if (!isLoupePinned) hideLoupe();
			}
		});
		wrap.addEventListener('pointercancel', (e) => {
			if (e.pointerType === 'touch') {
				try { wrap.releasePointerCapture(e.pointerId); } catch {}
				touchStartPos = null;
				touchDragMoved = false;
				if (!isLoupePinned) hideLoupe();
			}
		});
		wrap.addEventListener('pointerleave', (e) => {
			isPointerOver = false;
			if (e.pointerType !== 'touch' && !isLoupePinned) hideLoupe();
		});
		wrap.addEventListener('click', (e) => handleFrameClick(e, wrap));
	}

	if (wrapSrc) {
		attachLoupeEvents(wrapSrc);
		wrapSrc.addEventListener('wheel', handleLoupeWheel, { passive: false });
	}
	if (wrapDec) {
		attachLoupeEvents(wrapDec);
		wrapDec.addEventListener('wheel', handleLoupeWheel, { passive: false });
	}
	previewGrid?.addEventListener('wheel', handleLoupeWheel, { passive: false });

	// --- Codec Capabilities Probe ---
	function getProbeDimensions(): { width: number; height: number } {
		const isMobileDevice = isMobileOrTabletDevice();
		if (selectedScene === 'custom' && srcVideo && srcVideo.videoWidth > 0 && srcVideo.videoHeight > 0) {
			const maxW = isMobileDevice ? 1920 : 3840;
			const maxH = isMobileDevice ? 1080 : 2160;
			const scale = Math.min(1, maxW / srcVideo.videoWidth, maxH / srcVideo.videoHeight);
			return {
				width: Math.max(2, Math.round(srcVideo.videoWidth * scale) & ~1),
				height: Math.max(2, Math.round(srcVideo.videoHeight * scale) & ~1),
			};
		}
		if (selectedScene === '4k') {
			return isMobileDevice ? { width: 1920, height: 1080 } : { width: 3840, height: 2160 };
		}
		return { width: 1920, height: 1080 };
	}

	function getQualityProfile(isHighRes: boolean): { bitrate: number; latencyMode: 'quality' | 'realtime'; bitrateMode: 'variable' | 'constant' } {
		if (selectedQuality === 'low') {
			return {
				bitrate: isHighRes ? 3_500_000 : 750_000,
				latencyMode: 'realtime',
				bitrateMode: 'constant',
			};
		}
		if (selectedQuality === 'high') {
			return {
				bitrate: isHighRes ? 50_000_000 : 18_000_000,
				latencyMode: 'quality',
				bitrateMode: 'variable',
			};
		}
		return {
			bitrate: isHighRes ? 20_000_000 : 5_000_000,
			latencyMode: 'quality',
			bitrateMode: 'variable',
		};
	}

	function upgradeHwStatus(current: HwProbeStatus, next: HwProbeStatus): HwProbeStatus {
		const rank: Record<HwProbeStatus, number> = { na: 0, sw: 1, unk: 2, hw: 3 };
		return rank[next] > rank[current] ? next : current;
	}

	async function probeCodecCapabilities(force = false) {
		if (
			typeof VideoEncoder === 'undefined' ||
			typeof VideoDecoder === 'undefined' ||
			typeof VideoEncoder.isConfigSupported !== 'function' ||
			typeof VideoDecoder.isConfigSupported !== 'function'
		) {
			return;
		}

		const { width, height } = getProbeDimensions();
		const isHighRes = width > 1920 || height > 1080;
		const { bitrate, latencyMode, bitrateMode } = getQualityProfile(isHighRes);
		const probeKey = `${width}x${height}:${bitrate}:${latencyMode}:${bitrateMode}`;
		if (!force && capabilityProbed && probeKey === lastProbeKey) return;

		const myProbeId = ++activeProbeId;

		const probeList: Record<string, { codecs: string[]; mime: string }> = {
			avc: {
				codecs: isHighRes ? ['avc1.640033', 'avc1.4d0033', 'avc1.640034'] : ['avc1.640028', 'avc1.4d0028', 'avc1.420028'],
				mime: 'video/mp4',
			},
			vp9: {
				codecs: isHighRes ? ['vp09.00.51.08', 'vp09.00.50.08'] : ['vp09.00.40.08', 'vp09.00.41.08'],
				mime: 'video/webm',
			},
			hevc: {
				codecs: isHighRes
					? ['hvc1.1.6.L150.B0', 'hev1.1.6.L150.B0', 'hvc1.1.6.L153.B0', 'hev1.1.6.L153.B0']
					: ['hvc1.1.6.L120.B0', 'hev1.1.6.L120.B0', 'hvc1.1.6.L93.B0', 'hev1.1.6.L93.B0'],
				mime: 'video/mp4',
			},
			av1: {
				codecs: isHighRes ? ['av01.0.12M.08', 'av01.0.13M.08'] : ['av01.0.08M.08', 'av01.0.05M.08'],
				mime: 'video/mp4',
			},
		};

		const entries = await Promise.all(
			Object.entries(probeList).map(async ([codecKey, entry]): Promise<[string, CodecCap]> => {
				const cap: CodecCap = {
					encSupported: false,
					encHw: 'na',
					encSw: false,
					decSupported: false,
					decHw: 'na',
					decSw: false,
				};

				const probeMcEnc = (codec: string): Promise<boolean | null> =>
					probeMcEncoderPower(
						navigator.mediaCapabilities,
						buildWebrtcEncoderContentTypes(codecKey, codec).map((contentType) => ({
							type: 'webrtc' as const,
							video: { contentType, width, height, bitrate, framerate: 24 },
						})),
						[
							{
								type: 'record',
								video: { contentType: `${entry.mime}; codecs="${codec}"`, width, height, bitrate, framerate: 24 },
							},
						]
					);
				const probeMcDec = async (codec: string): Promise<boolean | null> => {
					if (!navigator.mediaCapabilities?.decodingInfo) return null;
					try {
						const mcDec = await navigator.mediaCapabilities.decodingInfo({
							type: 'file',
							video: { contentType: `${entry.mime}; codecs="${codec}"`, width, height, bitrate, framerate: 24 },
						} as any);
						if (!mcDec?.supported) return null;
						return mcDec.powerEfficient === true ? true : mcDec.powerEfficient === false ? false : null;
					} catch {
						return null;
					}
				};

				const checkEncHw = async () => {
					for (const c of entry.codecs) {
						try {
							const [res, mcPower] = await Promise.all([
								VideoEncoder.isConfigSupported({
									codec: c,
									width,
									height,
									bitrate,
									framerate: 24,
									latencyMode,
									bitrateMode,
									hardwareAcceleration: 'prefer-hardware',
								}),
								probeMcEnc(c),
							]);
							if (res?.supported) {
								cap.encSupported = true;
								const status: HwProbeStatus = mcPower === true ? 'hw' : mcPower === false ? 'sw' : 'unk';
								cap.encHw = upgradeHwStatus(cap.encHw, status);
								if (cap.encHw === 'hw') break;
							}
						} catch {}
					}
				};

				const checkEncSw = async () => {
					for (const c of entry.codecs) {
						try {
							const res = await VideoEncoder.isConfigSupported({
								codec: c,
								width,
								height,
								bitrate,
								framerate: 24,
								latencyMode,
								bitrateMode,
								hardwareAcceleration: 'prefer-software',
							});
							if (res?.supported) {
								cap.encSw = true;
								break;
							}
						} catch {}
					}
				};

				const checkDecHw = async () => {
					for (const c of entry.codecs) {
						try {
							const [res, mcPower] = await Promise.all([
								VideoDecoder.isConfigSupported({
									codec: c,
									codedWidth: width,
									codedHeight: height,
									hardwareAcceleration: 'prefer-hardware',
								}),
								probeMcDec(c),
							]);
							if (res?.supported) {
								cap.decSupported = true;
								const status: HwProbeStatus = mcPower === true ? 'hw' : mcPower === false ? 'sw' : 'unk';
								cap.decHw = upgradeHwStatus(cap.decHw, status);
								if (cap.decHw === 'hw') break;
							}
						} catch {}
					}
				};

				const checkDecSw = async () => {
					for (const c of entry.codecs) {
						try {
							const res = await VideoDecoder.isConfigSupported({
								codec: c,
								codedWidth: width,
								codedHeight: height,
								hardwareAcceleration: 'prefer-software',
							});
							if (res?.supported) {
								cap.decSw = true;
								break;
							}
						} catch {}
					}
				};

				await Promise.all([checkEncHw(), checkEncSw(), checkDecHw(), checkDecSw()]);
				return [codecKey, cap];
			})
		);

		if (myProbeId !== activeProbeId) return;
		for (const [codecKey, cap] of entries) {
			codecCapabilities[codecKey] = cap;
		}

		lastProbeKey = probeKey;
		capabilityProbed = true;
		renderCapabilityBadges();
		updateStatusHint();
	}

	function renderCapabilityBadges() {
		codecSegBtns.forEach((btn) => {
			const cKey = btn.getAttribute('data-codec');
			if (!cKey || !codecCapabilities[cKey]) return;
			const cap = codecCapabilities[cKey];
			btn.querySelector('.codec-badge-dot')?.remove();

			const baseTitle = btn.getAttribute('data-base-title') ?? btn.getAttribute('title') ?? '';
			if (!btn.hasAttribute('data-base-title') && baseTitle) {
				btn.setAttribute('data-base-title', baseTitle);
			}

			btn.classList.remove('unsupported');
			const badge = classifyCodecBadge(cap);
			const dot = document.createElement('span');
			dot.className = `codec-badge-dot ${badge.kind}`;
			if (badge.unsupported) btn.classList.add('unsupported');
			dot.title = badge.description;
			btn.setAttribute('title', baseTitle ? `${baseTitle} - ${badge.description}` : badge.description);
			btn.appendChild(dot);
		});
	}

	// --- Diff / Heatmap Renderer (downsampled working buffer for fluid 24fps playback) ---
	const diffSrcCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(960, 540) : document.createElement('canvas');
	const diffDecCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(960, 540) : document.createElement('canvas');
	const diffOutCanvas = document.createElement('canvas');
	diffOutCanvas.width = 960;
	diffOutCanvas.height = 540;
	let diffOutImg: ImageData | null = null;

	function renderDiffFrame(
		targetCanvas: HTMLCanvasElement,
		srcSource: ImageBitmap | HTMLCanvasElement | HTMLVideoElement,
		decBitmap: ImageBitmap,
		width: number,
		height: number,
		mode: 'diff' | 'heatmap'
	) {
		// Work at up to 960px wide so CPU loop finishes in <6ms even for 4K masters
		const workW = Math.min(width, 960);
		const workH = Math.max(2, Math.round((workW * height) / Math.max(1, width)));

		if (
			diffSrcCanvas.width !== workW ||
			diffSrcCanvas.height !== workH ||
			diffDecCanvas.width !== workW ||
			diffDecCanvas.height !== workH ||
			diffOutCanvas.width !== workW ||
			diffOutCanvas.height !== workH
		) {
			diffSrcCanvas.width = workW;
			diffSrcCanvas.height = workH;
			diffDecCanvas.width = workW;
			diffDecCanvas.height = workH;
			diffOutCanvas.width = workW;
			diffOutCanvas.height = workH;
			diffOutImg = null;
		}

		const sCtx = diffSrcCanvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
		const dCtx = diffDecCanvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
		const oCtx = diffOutCanvas.getContext('2d');
		const tCtx = targetCanvas.getContext('2d');
		if (!sCtx || !dCtx || !oCtx || !tCtx) return;

		sCtx.drawImage(srcSource as any, 0, 0, workW, workH);
		dCtx.drawImage(decBitmap, 0, 0, workW, workH);

		const sData = sCtx.getImageData(0, 0, workW, workH);
		const dData = dCtx.getImageData(0, 0, workW, workH);
		if (!diffOutImg || diffOutImg.width !== workW || diffOutImg.height !== workH) {
			diffOutImg = oCtx.createImageData(workW, workH);
		}
		const outImg = diffOutImg;
		const sPix = sData.data;
		const dPix = dData.data;
		const outPix = outImg.data;
		const len = sPix.length;

		if (mode === 'diff') {
			for (let i = 0; i < len; i += 4) {
				outPix[i] = Math.min(255, Math.abs(sPix[i] - dPix[i]) * 8);
				outPix[i + 1] = Math.min(255, Math.abs(sPix[i + 1] - dPix[i + 1]) * 8);
				outPix[i + 2] = Math.min(255, Math.abs(sPix[i + 2] - dPix[i + 2]) * 8);
				outPix[i + 3] = 255;
			}
		} else {
			for (let i = 0; i < len; i += 4) {
				const dr = sPix[i] - dPix[i];
				const dg = sPix[i + 1] - dPix[i + 1];
				const db = sPix[i + 2] - dPix[i + 2];
				const err = Math.sqrt((dr * dr + dg * dg + db * db) / 3);
				const t = Math.min(1.0, (err * 8) / 255);
				const [cr, cg, cb] = turboColormap(t);
				outPix[i] = cr;
				outPix[i + 1] = cg;
				outPix[i + 2] = cb;
				outPix[i + 3] = 255;
			}
		}
		oCtx.putImageData(outImg, 0, 0);
		tCtx.drawImage(diffOutCanvas, 0, 0, width, height);
	}

	function drawGopSparkline() {
		if (!sparklineCanvas) return;
		const ctx = sparklineCanvas.getContext('2d');
		if (!ctx) return;

		const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
		const dpr = window.devicePixelRatio || 1;
		const w = sparklineCssW || 480;
		const h = sparklineCssH || 16;

		if (sparklineCanvas.width !== Math.round(w * dpr) || sparklineCanvas.height !== Math.round(h * dpr)) {
			sparklineCanvas.width = Math.round(w * dpr);
			sparklineCanvas.height = Math.round(h * dpr);
		}
		ctx.resetTransform();
		ctx.scale(dpr, dpr);
		ctx.clearRect(0, 0, w, h);

		if (sparklineChunks.length === 0 || processedStartFrameLoaded < 0) {
			ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.15)' : 'rgba(15, 23, 42, 0.14)';
			ctx.fillRect(0, h - 1, w, 1);
			ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.55)' : 'rgba(15, 23, 42, 0.58)';
			ctx.font = '9px ui-monospace, monospace';
			ctx.textAlign = 'center';
			ctx.textBaseline = 'middle';
			ctx.fillText('Compressed Bitstream (Click "Start" to transcode)', w / 2, h / 2);
			return;
		}

		ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.12)';
		ctx.fillRect(0, h - 1, w, 1);

		const startX = (processedStartFrameLoaded / TOTAL_CLIP_FRAMES) * w;
		const spanWidth = (TEST_WINDOW_FRAMES / TOTAL_CLIP_FRAMES) * w;
		const isWindowAligned = rangeStartFrame === processedStartFrameLoaded;
		ctx.fillStyle = isDark
			? (isWindowAligned ? 'rgba(56, 189, 248, 0.55)' : 'rgba(56, 189, 248, 0.3)')
			: (isWindowAligned ? 'rgba(2, 132, 199, 0.65)' : 'rgba(2, 132, 199, 0.3)');
		ctx.fillRect(startX, h - 1, spanWidth, 1);

		const n = sparklineChunks.length;
		const maxSize = Math.max(...sparklineChunks.map((c) => c.size), 1);
		const gap = 1.5;
		const barW = Math.max(2, (spanWidth - (n - 1) * gap) / n);
		const sliderGlobalFrame = rangeStartFrame + currentFrameIdx;

		for (let i = 0; i < n; i++) {
			const chunk = sparklineChunks[i];
			const barH = Math.max(3, (chunk.size / maxSize) * (h - 4));
			const bx = startX + i * (barW + gap);
			const by = h - barH - 1;

			const barGlobalFrame = processedStartFrameLoaded + i;
			const isUnderSlider = barGlobalFrame === sliderGlobalFrame;
			const isInsideActiveWindow = barGlobalFrame >= rangeStartFrame && barGlobalFrame < rangeStartFrame + TEST_WINDOW_FRAMES;
			const isKey = chunk.type === 'key';

			if (isKey) {
				ctx.fillStyle = isDark
					? (isUnderSlider ? '#ea580c' : isInsideActiveWindow ? '#f97316' : 'rgba(249, 115, 22, 0.45)')
					: (isUnderSlider ? '#c2410c' : isInsideActiveWindow ? '#d9480f' : 'rgba(217, 72, 15, 0.38)');
			} else {
				ctx.fillStyle = isDark
					? (isUnderSlider ? '#ffffff' : isInsideActiveWindow ? 'rgba(148, 163, 184, 0.68)' : 'rgba(148, 163, 184, 0.35)')
					: (isUnderSlider ? '#0f172a' : isInsideActiveWindow ? 'rgba(51, 65, 85, 0.58)' : 'rgba(100, 116, 139, 0.3)');
			}
			ctx.fillRect(bx, by, barW, barH);

			if (isUnderSlider) {
				ctx.strokeStyle = isDark ? '#ffffff' : '#0f172a';
				ctx.lineWidth = 1.5;
				ctx.strokeRect(bx - 0.5, by - 0.5, barW + 1, barH + 1);
			}
			if (isKey) {
				ctx.fillStyle = isDark
					? (isInsideActiveWindow ? '#38bdf8' : 'rgba(56, 189, 248, 0.45)')
					: (isInsideActiveWindow ? '#0284c7' : 'rgba(2, 132, 199, 0.4)');
				ctx.fillRect(bx, by - 1.5, barW, 1.5);
			}
		}
	}

	async function computeAllQualityMetrics(
		totalFrames: number,
		width: number,
		height: number,
		runId: number,
		expectedScene: '4k' | '1080p' | 'smpte' | 'custom',
		expectedStartFrame: number
	) {
		frameQualityMetrics = [];
		let sumPsnr = 0;
		let sumSsim = 0;
		let validFrames = 0;

		const sampleW = Math.min(width, METRIC_PROXY_MAX_WIDTH);
		const sampleH = Math.max(8, Math.round((sampleW * height) / Math.max(1, width)));
		const sCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(sampleW, sampleH) : document.createElement('canvas');
		sCanvas.width = sampleW;
		sCanvas.height = sampleH;
		const sCtx = sCanvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;

		const dCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(sampleW, sampleH) : document.createElement('canvas');
		dCanvas.width = sampleW;
		dCanvas.height = sampleH;
		const dCtx = dCanvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
		if (!sCtx || !dCtx) return;

		for (let i = 0; i < totalFrames; i++) {
			if (runId !== activeRunId || codecModal?.classList.contains('hidden') || selectedScene !== expectedScene) return;
			if (!decodedBitmaps[i]) continue;

			if (expectedScene === 'smpte') {
				drawSmpteScene(sCtx, sampleW, sampleH, expectedStartFrame + i, 60);
			} else if (sourceBitmaps[i]) {
				sCtx.drawImage(sourceBitmaps[i], 0, 0, sampleW, sampleH);
			} else {
				continue;
			}

			dCtx.drawImage(decodedBitmaps[i], 0, 0, sampleW, sampleH);
			const sData = sCtx.getImageData(0, 0, sampleW, sampleH);
			const dData = dCtx.getImageData(0, 0, sampleW, sampleH);

			const metric = computePsnrAndSsim(sData, dData);
			frameQualityMetrics[i] = metric;
			sumPsnr += metric.psnr;
			sumSsim += metric.ssim;
			validFrames++;

			// Yield periodically to keep timeline & playback responsive
			if (i % 4 === 3) {
				await new Promise((r) => window.setTimeout(r, 0));
			}
		}

		if (runId !== activeRunId) return;
		if (validFrames > 0) {
			avgPsnr = Math.round((sumPsnr / validFrames) * 10) / 10;
			avgSsim = Math.round((sumSsim / validFrames) * 1000) / 1000;
			if (metricQuality) {
				metricQuality.innerHTML = `${avgPsnr.toFixed(1)} <span class="webgpu-tile-sub">dB · ${avgSsim.toFixed(3)} SSIM</span>`;
				metricQuality.title = formatQualityTooltip(avgPsnr, avgSsim, `Average across ${validFrames} frames`);
			}
			syncTimelineUI(currentFrameIdx);
		}
	}

	function handleCustomClipFile(file: File) {
		if (!file.type.startsWith('video/') && !file.name.match(/\.(mp4|webm|mov|mkv)$/i)) {
			setStatusBanner('warn', 'Unsupported file format. Please drop an MP4, WebM, or MOV video file.');
			return;
		}

		// Cancel any in-flight verification/extraction run before freeing shared bitmaps
		activeRunId++;
		closeActiveCodecs();
		abortBlobFetches();
		revokeNonActiveSceneBlobs(undefined);
		isRunning = false;
		if (runBtn) runBtn.disabled = false;
		const btnLabel = document.getElementById('codec-btn-label');
		if (btnLabel) btnLabel.textContent = 'Start';
		stopPlayback();

		if (customVideoUrl) {
			try { URL.revokeObjectURL(customVideoUrl); } catch {}
		}

		customVideoUrl = URL.createObjectURL(file);
		customFileName = file.name;
		customClipScaleNote = '';
		selectedScene = 'custom';
		updateFooterSourceInfo();
		setSegmentedActive(sceneSegBtns, 'data-scene', 'custom');

		closeBitmaps(sourceBitmaps);
		sourceBitmaps = [];
		sourceSceneLoaded = '';
		sourceStartFrameLoaded = -1;
		closeBitmaps(decodedBitmaps);
		decodedBitmaps = [];
		decodedSceneLoaded = '';
		decodedStartFrameLoaded = -1;
		processedStartFrameLoaded = -1;
		sparklineChunks = [];
		frameQualityMetrics = [];
		avgPsnr = 0;
		avgSsim = 0;
		lastRunSummary = '';
		lastRunSummaryTitle = '';
		lastEncFpsHtml = '';
		lastDecFpsHtml = '';
		setRunSummary(`Window ${rangeStartFrame + 1}\u2013${rangeStartFrame + TEST_WINDOW_FRAMES}`, 'neutral', 'Active 24-frame benchmark window (Drag bracket to move)');
		drawGopSparkline();

		if (srcVideo) {
			srcVideo.classList.remove('hidden');
			setVideoDirectSrc(customVideoUrl);
			customClipMetaAbort?.abort();
			const abort = new AbortController();
			customClipMetaAbort = abort;
			const loadedClipUrl = customVideoUrl;
			srcVideo.addEventListener('loadedmetadata', () => {
				if (customClipMetaAbort === abort) customClipMetaAbort = null;
				if (selectedScene === 'custom' && customVideoUrl === loadedClipUrl) {
					void probeCodecCapabilities();
				}
			}, { once: true, signal: abort.signal });
		}
		srcCanvas?.classList.add('hidden');
		if (decCanvas) {
			decCanvas.removeAttribute('data-has-frame');
			const dCtx = decCanvas.getContext('2d');
			dCtx?.clearRect(0, 0, decCanvas.width, decCanvas.height);
		}
		if (decPlaceholder) {
			decPlaceholder.style.display = 'flex';
			const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
			decPlaceholder.innerHTML = `<span>Loaded local clip: <strong>${escapeHtml(customFileName)}</strong> (${sizeMb} MB). Click &ldquo;Start&rdquo; to test.</span>`;
		}
		setStatusBanner('success', `Custom clip loaded: ${customFileName} (local only). Click "Start" to test.`);
		syncTimelineUI(0);
	}

	function attachDropzone(wrap: HTMLElement) {
		wrap.addEventListener('dragover', (e) => {
			e.preventDefault();
			e.stopPropagation();
			wrap.classList.add('drag-over');
		});
		wrap.addEventListener('dragleave', (e) => {
			e.preventDefault();
			e.stopPropagation();
			wrap.classList.remove('drag-over');
		});
		wrap.addEventListener('drop', (e) => {
			e.preventDefault();
			e.stopPropagation();
			wrap.classList.remove('drag-over');
			if (e.dataTransfer?.files?.[0]) handleCustomClipFile(e.dataTransfer.files[0]);
		});
	}
	if (wrapSrc) attachDropzone(wrapSrc);
	if (wrapDec) attachDropzone(wrapDec);

	customFileInput?.addEventListener('change', () => {
		if (customFileInput.files?.[0]) {
			handleCustomClipFile(customFileInput.files[0]);
		}
	});

	viewModeBtns.forEach((btn) => {
		btn.onclick = () => {
			const mode = (btn.getAttribute('data-view') as 'normal' | 'diff' | 'heatmap') || 'normal';
			currentViewMode = mode;
			setSegmentedActive(viewModeBtns, 'data-view', mode);
			updateLoupePills();
			syncTimelineUI(currentFrameIdx);
		};
	});

	if (sparklineCanvas) {
		sparklineCanvas.addEventListener('mousemove', (e) => {
			if (sparklineChunks.length === 0 || processedStartFrameLoaded < 0) return;
			const rect = sparklineCanvas.getBoundingClientRect();
			const mx = e.clientX - rect.left;
			const w = rect.width;
			const startX = (processedStartFrameLoaded / TOTAL_CLIP_FRAMES) * w;
			const spanWidth = (TEST_WINDOW_FRAMES / TOTAL_CLIP_FRAMES) * w;

			if (mx < startX || mx > startX + spanWidth) {
				sparklineTooltip?.classList.add('hidden');
				return;
			}
			const n = sparklineChunks.length;
			const gap = 1.5;
			const barW = Math.max(2, (spanWidth - (n - 1) * gap) / n);
			const idx = Math.max(0, Math.min(n - 1, Math.floor((mx - startX) / (barW + gap))));
			const chunk = sparklineChunks[idx];
			if (sparklineTooltip && chunk) {
				sparklineTooltip.classList.remove('hidden');
				const kb = (chunk.size / 1024).toFixed(1);
				const qStr = frameQualityMetrics[idx] ? ` · ${frameQualityMetrics[idx].psnr.toFixed(1)} dB` : '';
				sparklineTooltip.textContent = `Frame ${processedStartFrameLoaded + idx + 1}: ${kb} KB (${chunk.type === 'key' ? 'I-Frame Key' : 'P-Frame'})${qStr}`;
				sparklineTooltip.style.left = `${Math.max(40, Math.min(rect.width - 40, mx))}px`;
			}
		});
		sparklineCanvas.addEventListener('mouseleave', () => sparklineTooltip?.classList.add('hidden'));
		sparklineCanvas.addEventListener('click', (e) => {
			if (sparklineChunks.length === 0 || processedStartFrameLoaded < 0) return;
			const rect = sparklineCanvas.getBoundingClientRect();
			const mx = e.clientX - rect.left;
			const w = rect.width;
			const startX = (processedStartFrameLoaded / TOTAL_CLIP_FRAMES) * w;
			const spanWidth = (TEST_WINDOW_FRAMES / TOTAL_CLIP_FRAMES) * w;
			if (mx >= startX && mx <= startX + spanWidth) {
				const n = sparklineChunks.length;
				const gap = 1.5;
				const barW = Math.max(2, (spanWidth - (n - 1) * gap) / n);
				const idx = Math.max(0, Math.min(n - 1, Math.floor((mx - startX) / (barW + gap))));
				if (rangeStartFrame !== processedStartFrameLoaded) setRangeStartFrame(processedStartFrameLoaded, idx);
				else seekToFrame(idx);
			}
		});
	}

	function closeCodecModal() {
		if (!codecModal || codecModal.classList.contains('hidden')) return;
		activeRunId++;
		closeActiveCodecs();
		isRunning = false;
		if (runBtn) runBtn.disabled = false;
		const labelEl = document.getElementById('codec-btn-label');
		if (labelEl) labelEl.textContent = 'Start';
		stopPlayback();
		if (wheelDecayTimer !== null) {
			window.clearTimeout(wheelDecayTimer);
			wheelDecayTimer = null;
		}
		if (suppressClickResetTimer !== null) {
			window.clearTimeout(suppressClickResetTimer);
			suppressClickResetTimer = null;
		}
		suppressNextClickFromTouch = false;
		touchStartPos = null;
		touchDragMoved = false;
		wheelAccumulator = 0;
		isScrubbingPlayhead = false;
		isDraggingRange = false;
		playhead?.classList.remove('is-dragging');
		rangeWindow?.classList.remove('is-dragging');
		trackBar?.classList.remove('is-dragging');
		srcVideo?.pause();

		closeBitmaps(sourceBitmaps);
		sourceBitmaps = [];
		sourceSceneLoaded = '';
		sourceStartFrameLoaded = -1;
		closeBitmaps(decodedBitmaps);
		decodedBitmaps = [];
		decodedSceneLoaded = '';
		decodedStartFrameLoaded = -1;
		processedStartFrameLoaded = -1;

		if (customFileInput) customFileInput.value = '';
		customClipScaleNote = '';
		customClipMetaAbort?.abort();
		customClipMetaAbort = null;
		if (customVideoUrl) {
			try { URL.revokeObjectURL(customVideoUrl); } catch {}
			customVideoUrl = null;
			customFileName = '';
			if (selectedScene === 'custom') {
				selectedScene = '1080p';
				setSegmentedActive(sceneSegBtns, 'data-scene', '1080p');
			}
		}
		clearVideoBlobCache();
		if (srcVideo && srcVideo.src.startsWith('blob:')) {
			srcVideo.removeAttribute('src');
			loadVideoForScene(selectedScene === '4k' ? '4k' : '1080p', false);
		}

		sparklineChunks = [];
		frameQualityMetrics = [];
		avgPsnr = 0;
		avgSsim = 0;
		lastEncFpsHtml = '';
		lastDecFpsHtml = '';
		sparklineTooltip?.classList.add('hidden');
		codecNativeFsActive = false;
		const fsEl = getFullscreenElement();
		if (fsEl && codecModal.contains(fsEl)) {
			void exitAnyFullscreen(codecModal);
		}

		codecModal.classList.remove('is-maximized');
		closeModalFocus(codecModal);
		codecModal.classList.add('hidden');
		updateMaximizeUi(false);
		if (!hasActiveModal()) {
			document.documentElement.style.overflow = '';
			document.body.style.overflow = '';
		}
		setCapPopoverOpen(false);
		forceHideLoupe();
		popModalHistory('codec-modal');
	}

	function setRangeStartFrame(newStart: number, targetRelFrame?: number) {
		stopPlayback();
		rangeStartFrame = Math.max(0, Math.min(MAX_START_FRAME, newStart));
		const sFrame = rangeStartFrame + 1;
		const eFrame = rangeStartFrame + TEST_WINDOW_FRAMES;
		if (rangeWindow) {
			rangeWindow.style.left = `${(rangeStartFrame / TOTAL_CLIP_FRAMES) * 100}%`;
			rangeWindow.setAttribute('aria-valuenow', String(sFrame));
			rangeWindow.setAttribute('aria-valuetext', `Frames ${sFrame} to ${eFrame}`);
		}

		const nextRel = targetRelFrame !== undefined ? targetRelFrame : currentFrameIdx;
		const targetFrame = Number.isNaN(nextRel) ? 0 : Math.max(0, Math.min(TEST_WINDOW_FRAMES - 1, nextRel));
		syncTimelineUI(targetFrame);

		if (decodedStartFrameLoaded >= 0 && (rangeStartFrame !== decodedStartFrameLoaded || selectedScene !== decodedSceneLoaded)) {
			setRunSummary(`Window ${sFrame}\u2013${eFrame} · Pending`, 'neutral', `Selected Frames ${sFrame}\u2013${eFrame} (24 frames). Click "Start" to transcode new range.`);
		} else if (lastRunSummary && rangeStartFrame === decodedStartFrameLoaded && selectedScene === decodedSceneLoaded) {
			setRunSummary(lastRunSummary, 'success', lastRunSummaryTitle);
		} else {
			setRunSummary(`Window ${sFrame}\u2013${eFrame}`, 'neutral', 'Active 24-frame benchmark window (Drag bracket to move)');
		}
	}

	function syncTimelineUI(relFrameIdx: number) {
		currentFrameIdx = Math.max(0, Math.min(TEST_WINDOW_FRAMES - 1, relFrameIdx));
		const globalFrame = rangeStartFrame + currentFrameIdx;

		const cachedDecIdx =
			selectedScene === decodedSceneLoaded && decodedStartFrameLoaded >= 0
				? globalFrame - decodedStartFrameLoaded
				: -1;
		const hasCachedDecoded = cachedDecIdx >= 0 && cachedDecIdx < TEST_WINDOW_FRAMES && !!decodedBitmaps[cachedDecIdx];
		const curQ = hasCachedDecoded ? frameQualityMetrics[cachedDecIdx] : null;
		const isPendingRange = decodedStartFrameLoaded >= 0 && !hasCachedDecoded;

		if (frameReadout) {
			frameReadout.textContent = `Frame ${currentFrameIdx + 1} / ${TEST_WINDOW_FRAMES}`;
			frameReadout.title = curQ
				? `Frame ${currentFrameIdx + 1}: ${curQ.psnr.toFixed(1)} dB PSNR · ${curQ.ssim.toFixed(3)} SSIM (${METRIC_PROXY_MAX_WIDTH} px proxy)`
				: '';
		}

		if (isPendingRange) {
			if (metricEncFps) metricEncFps.innerHTML = '-- <span class="webgpu-tile-sub">FPS (Pending)</span>';
			if (metricDecFps) metricDecFps.innerHTML = '-- <span class="webgpu-tile-sub">FPS (Pending)</span>';
		} else {
			if (metricEncFps && lastEncFpsHtml) metricEncFps.innerHTML = lastEncFpsHtml;
			if (metricDecFps && lastDecFpsHtml) metricDecFps.innerHTML = lastDecFpsHtml;
		}

		if (metricQuality) {
			if (curQ && avgPsnr > 0) {
				const ssimVal = avgSsim > 0 ? avgSsim : curQ.ssim;
				metricQuality.innerHTML = `${avgPsnr.toFixed(1)} <span class="webgpu-tile-sub">dB · ${ssimVal.toFixed(3)} SSIM</span>`;
				metricQuality.title = formatQualityTooltip(curQ.psnr, curQ.ssim, `Frame ${currentFrameIdx + 1} (${globalFrame + 1})`);
			} else if (isPendingRange) {
				metricQuality.innerHTML = '-- <span class="webgpu-tile-sub">(Pending transcode)</span>';
				metricQuality.title = 'Selected range has not been transcoded yet. Click "Start" to test.';
			}
		}

		if (playhead) {
			playhead.style.left = `${(globalFrame / TOTAL_CLIP_FRAMES) * 100}%`;
			playhead.setAttribute('aria-valuenow', String(currentFrameIdx + 1));
			playhead.setAttribute('aria-valuetext', `Frame ${currentFrameIdx + 1} of ${TEST_WINDOW_FRAMES}`);
		}
		drawGopSparkline();

		const cachedSrcIdx =
			selectedScene === sourceSceneLoaded && sourceStartFrameLoaded >= 0
				? globalFrame - sourceStartFrameLoaded
				: -1;
		const hasCachedSource = cachedSrcIdx >= 0 && cachedSrcIdx < TEST_WINDOW_FRAMES && !!sourceBitmaps[cachedSrcIdx];

		if (selectedScene === 'smpte') {
			srcVideo?.classList.add('hidden');
			if (srcCanvas) {
				srcCanvas.classList.remove('hidden');
				const ctx = srcCanvas.getContext('2d');
				if (ctx) drawSmpteScene(ctx, srcCanvas.width, srcCanvas.height, globalFrame, 60);
			}
		} else if (hasCachedSource && srcCanvas) {
			if (srcVideo && !srcVideo.classList.contains('hidden')) srcVideo.classList.add('hidden');
			srcCanvas.classList.remove('hidden');
			const ctx = srcCanvas.getContext('2d');
			ctx?.drawImage(sourceBitmaps[cachedSrcIdx], 0, 0, srcCanvas.width, srcCanvas.height);
		} else if (srcVideo) {
			if (srcCanvas && !srcCanvas.classList.contains('hidden')) srcCanvas.classList.add('hidden');
			srcVideo.classList.remove('hidden');
			if (!isPlaying && srcVideo.readyState >= 1) {
				const rawTime = (globalFrame + 0.5) / 24;
				srcVideo.currentTime =
					Number.isFinite(srcVideo.duration) && srcVideo.duration > 0
						? Math.min(rawTime, Math.max(0, srcVideo.duration - 0.02))
						: rawTime;
			}
		}

		if (hasCachedDecoded && decCanvas) {
			const ctx = decCanvas.getContext('2d');
			if (ctx) {
				if (currentViewMode === 'normal') {
					ctx.drawImage(decodedBitmaps[cachedDecIdx], 0, 0, decCanvas.width, decCanvas.height);
				} else {
					const srcImg =
						selectedScene === 'smpte'
							? srcCanvas!
							: hasCachedSource
								? sourceBitmaps[cachedSrcIdx]
								: srcCanvas || srcVideo!;
					renderDiffFrame(decCanvas, srcImg, decodedBitmaps[cachedDecIdx], decCanvas.width, decCanvas.height, currentViewMode);
				}
				decCanvas.setAttribute('data-has-frame', 'true');
				if (decPlaceholder) decPlaceholder.style.display = 'none';
			}
		} else if (decCanvas) {
			decCanvas.removeAttribute('data-has-frame');
			const ctx = decCanvas.getContext('2d');
			if (ctx) {
				ctx.fillStyle = '#000000';
				ctx.fillRect(0, 0, decCanvas.width, decCanvas.height);
			}
			if (decPlaceholder) {
				decPlaceholder.style.display = 'flex';
				if (decodedBitmaps.length > 0 && decodedStartFrameLoaded >= 0) {
					decPlaceholder.innerHTML = `<span>Frame ${globalFrame + 1} outside transcode range (Frames ${decodedStartFrameLoaded + 1}&ndash;${decodedStartFrameLoaded + TEST_WINDOW_FRAMES}). Click &ldquo;Start&rdquo; to test.</span>`;
				} else {
					decPlaceholder.innerHTML = '<span>Awaiting verification run... Click &ldquo;Start&rdquo; to test.</span>';
				}
			}
		}

		if (lastNormX !== null && lastNormY !== null && (isLoupePinned || isPointerOver)) {
			updateLoupe(isLoupePinned ? pinnedNormX : lastNormX, isLoupePinned ? pinnedNormY : lastNormY);
		}
	}

	function seekToFrame(relFrameIdx: number) {
		currentFrameIdx = Math.max(0, Math.min(TEST_WINDOW_FRAMES - 1, relFrameIdx));
		syncTimelineUI(currentFrameIdx);
	}

	function startPlayback(loopPlayback = false) {
		if (isPlaying) return;
		if (currentFrameIdx >= TEST_WINDOW_FRAMES - 1) {
			currentFrameIdx = 0;
			syncTimelineUI(0);
		}
		isPlaying = true;
		const myPlaybackToken = ++playbackToken;
		iconPlay?.classList.add('hidden');
		iconPause?.classList.remove('hidden');
		playBtn?.setAttribute('aria-pressed', 'true');
		playBtn?.setAttribute('aria-label', 'Pause');

		const isCanvasReady =
			selectedScene === 'smpte' ||
			(!!srcCanvas && !srcCanvas.classList.contains('hidden') && sourceBitmaps.length === TEST_WINDOW_FRAMES);

		if (isCanvasReady) {
			let lastTime = 0;
			const loop = (now: number) => {
				if (!isPlaying || myPlaybackToken !== playbackToken) return;
				if (!lastTime) {
					lastTime = now;
				} else if (now - lastTime >= 41.667) {
					lastTime = now - ((now - lastTime) % 41.667);
					if (currentFrameIdx >= TEST_WINDOW_FRAMES - 1) {
						if (loopPlayback) {
							currentFrameIdx = 0;
							syncTimelineUI(0);
						} else {
							currentFrameIdx = TEST_WINDOW_FRAMES - 1;
							syncTimelineUI(TEST_WINDOW_FRAMES - 1);
							stopPlayback();
							return;
						}
					} else {
						currentFrameIdx++;
						syncTimelineUI(currentFrameIdx);
					}
				}
				playbackRaf = requestAnimationFrame(loop);
			};
			playbackRaf = requestAnimationFrame(loop);
		} else if (srcVideo) {
			const rawStartTime = rangeStartFrame / 24;
			const hasFiniteDur = Number.isFinite(srcVideo.duration) && srcVideo.duration > 0;
			const startTime = hasFiniteDur ? Math.min(rawStartTime, Math.max(0, srcVideo.duration - 0.1)) : rawStartTime;
			const rawEndTime = (rangeStartFrame + TEST_WINDOW_FRAMES) / 24;
			const endTime = hasFiniteDur ? Math.min(rawEndTime, Math.max(startTime + 0.04, srcVideo.duration - 0.02)) : rawEndTime;
			if (srcVideo.currentTime >= endTime - 0.05 || srcVideo.currentTime < startTime - 0.05) {
				srcVideo.currentTime = startTime;
			}
			const onVideoFrame = () => {
				videoFrameCallbackId = null;
				if (!isPlaying || myPlaybackToken !== playbackToken || !srcVideo || srcVideo.paused) return;
				const curTime = srcVideo.currentTime;
				const relIdx = Math.max(0, Math.min(TEST_WINDOW_FRAMES - 1, Math.round((curTime - startTime) * 24)));
				syncTimelineUI(relIdx);
				if (curTime >= endTime - 0.04) {
					if (loopPlayback) {
						srcVideo.currentTime = startTime;
						syncTimelineUI(0);
					} else {
						syncTimelineUI(TEST_WINDOW_FRAMES - 1);
						stopPlayback();
						return;
					}
				}
				if ('requestVideoFrameCallback' in srcVideo) {
					videoFrameCallbackId = (srcVideo as any).requestVideoFrameCallback(onVideoFrame);
				} else {
					playbackRaf = requestAnimationFrame(onVideoFrame);
				}
			};
			if ('requestVideoFrameCallback' in srcVideo) {
				videoFrameCallbackId = (srcVideo as any).requestVideoFrameCallback(onVideoFrame);
			} else {
				playbackRaf = requestAnimationFrame(onVideoFrame);
			}
			srcVideo.play().catch(() => stopPlayback());
		}
	}

	function stopPlayback() {
		playbackToken++;
		isPlaying = false;
		if (playbackRaf !== null) {
			cancelAnimationFrame(playbackRaf);
			playbackRaf = null;
		}
		if (videoFrameCallbackId !== null && srcVideo && typeof (srcVideo as any).cancelVideoFrameCallback === 'function') {
			try { (srcVideo as any).cancelVideoFrameCallback(videoFrameCallbackId); } catch {}
			videoFrameCallbackId = null;
		}
		if (srcVideo && !srcVideo.paused) srcVideo.pause();
		iconPlay?.classList.remove('hidden');
		iconPause?.classList.add('hidden');
		playBtn?.setAttribute('aria-pressed', 'false');
		playBtn?.setAttribute('aria-label', 'Play / Pause');
	}

	function togglePlayback() {
		if (isPlaying) stopPlayback();
		else startPlayback(false);
	}

	playBtn?.addEventListener('click', togglePlayback);
	prevFrameBtn?.addEventListener('click', () => {
		stopPlayback();
		seekToFrame(currentFrameIdx - 1);
	});
	nextFrameBtn?.addEventListener('click', () => {
		stopPlayback();
		seekToFrame(currentFrameIdx + 1);
	});

	let isScrubbingPlayhead = false;
	let isDraggingRange = false;
	let dragStartX = 0;
	let dragStartFrame = 0;
	let activeDragTarget: HTMLElement | null = null;

	function getFrameFromClientX(clientX: number): { relFrame: number; frameInMaster: number } {
		if (!trackBar) return { relFrame: 0, frameInMaster: 0 };
		const rect = trackBar.getBoundingClientRect();
		if (!rect.width) return { relFrame: 0, frameInMaster: 0 };
		const norm = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
		const frameInMaster = norm * TOTAL_CLIP_FRAMES;
		const relFrame = Math.max(0, Math.min(TEST_WINDOW_FRAMES - 1, Math.round(frameInMaster - rangeStartFrame)));
		return { relFrame, frameInMaster };
	}

	if (playhead && trackBar) {
		playhead.addEventListener('pointerdown', (e: PointerEvent) => {
			e.stopPropagation();
			e.preventDefault();
			isScrubbingPlayhead = true;
			isDraggingRange = false;
			stopPlayback();
			playhead.classList.add('is-dragging');
			activeDragTarget = playhead;
			try { playhead.setPointerCapture(e.pointerId); } catch {}
			seekToFrame(getFrameFromClientX(e.clientX).relFrame);
		});
		playhead.addEventListener('keydown', (e: KeyboardEvent) => {
			let nextFrame: number | null = null;
			if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nextFrame = currentFrameIdx - 1;
			else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nextFrame = currentFrameIdx + 1;
			else if (e.key === 'Home') nextFrame = 0;
			else if (e.key === 'End') nextFrame = TEST_WINDOW_FRAMES - 1;
			if (nextFrame !== null) {
				e.preventDefault();
				e.stopPropagation();
				stopPlayback();
				seekToFrame(nextFrame);
			}
		});
	}

	if (rangeWindow && trackBar) {
		rangeWindow.addEventListener('pointerdown', (e) => {
			if ((e.target as HTMLElement).closest('#codec-playhead')) return;
			e.stopPropagation();
			e.preventDefault();
			isDraggingRange = true;
			isScrubbingPlayhead = false;
			stopPlayback();
			dragStartX = e.clientX;
			dragStartFrame = rangeStartFrame;
			rangeWindow.classList.add('is-dragging');
			activeDragTarget = rangeWindow;
			try { rangeWindow.setPointerCapture(e.pointerId); } catch {}
		});
		rangeWindow.addEventListener('keydown', (e: KeyboardEvent) => {
			let nextStart: number | null = null;
			const step = e.shiftKey ? 6 : 1;
			if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nextStart = rangeStartFrame - step;
			else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nextStart = rangeStartFrame + step;
			else if (e.key === 'Home') nextStart = 0;
			else if (e.key === 'End') nextStart = MAX_START_FRAME;
			if (nextStart !== null) {
				e.preventDefault();
				e.stopPropagation();
				setRangeStartFrame(nextStart);
			}
		});

		trackBar.addEventListener('pointerdown', (e) => {
			if ((e.target as HTMLElement).closest('#codec-playhead, #codec-range-window')) return;
			e.preventDefault();
			const rect = trackBar.getBoundingClientRect();
			if (!rect.width) return;
			const clickFrame = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * TOTAL_CLIP_FRAMES;
			const newStart = Math.max(0, Math.min(MAX_START_FRAME, Math.round(clickFrame - TEST_WINDOW_FRAMES / 2)));
			const relFrame = Math.max(0, Math.min(TEST_WINDOW_FRAMES - 1, Math.round(clickFrame - newStart)));
			setRangeStartFrame(newStart, relFrame);

			isDraggingRange = true;
			isScrubbingPlayhead = false;
			dragStartX = e.clientX;
			dragStartFrame = newStart;
			trackBar.classList.add('is-dragging');
			activeDragTarget = trackBar;
			try { trackBar.setPointerCapture(e.pointerId); } catch {}
		});
	}

	window.addEventListener('pointermove', (e) => {
		if (isScrubbingPlayhead) {
			seekToFrame(getFrameFromClientX(e.clientX).relFrame);
		} else if (isDraggingRange && trackBar) {
			const rect = trackBar.getBoundingClientRect();
			if (!rect.width) return;
			const dFrames = ((e.clientX - dragStartX) / rect.width) * TOTAL_CLIP_FRAMES;
			const newStart = Math.max(0, Math.min(MAX_START_FRAME, Math.round(dragStartFrame + dFrames)));
			if (newStart !== rangeStartFrame) setRangeStartFrame(newStart);
		}
	});

	const endAllDrags = (e: PointerEvent) => {
		if (isScrubbingPlayhead) {
			isScrubbingPlayhead = false;
			playhead?.classList.remove('is-dragging');
		}
		if (isDraggingRange) {
			isDraggingRange = false;
			rangeWindow?.classList.remove('is-dragging');
			trackBar?.classList.remove('is-dragging');
		}
		if (activeDragTarget) {
			try { activeDragTarget.releasePointerCapture(e.pointerId); } catch {}
			activeDragTarget = null;
		}
	};
	window.addEventListener('pointerup', endAllDrags);
	window.addEventListener('pointercancel', endAllDrags);

	function updateStatusHint() {
		if (isRunning) return;

		const ua = navigator.userAgent;
		const isFirefox = /firefox/i.test(ua);
		const isSafari = /^((?!chrome|android).)*safari/i.test(ua);

		if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') {
			if (isFirefox) {
				setStatusBanner('warn', '⚠️ <strong>WebCodecs API</strong> is disabled by default in Firefox. Use Chrome or Edge.', true);
			} else if (isSafari) {
				setStatusBanner('warn', '⚠️ <strong>WebCodecs API</strong> is limited in Safari. Recommended: Chrome or Edge for full testing.', true);
			} else {
				setStatusBanner('warn', '⚠️ <strong>WebCodecs API</strong> not available in this browser. Use Chrome or Edge.', true);
			}
			if (runBtn) runBtn.disabled = true;
			return;
		}

		if (isSafari && (selectedCodec === 'vp9' || selectedCodec === 'av1') && capabilityProbed) {
			const cap = codecCapabilities[selectedCodec];
			const needsEnc = selectedPipeline !== 'decode';
			const needsDec = selectedPipeline !== 'encode';
			const canEnc = !!cap && (selectedMode === 'prefer-hardware' ? cap.encSupported : cap.encSupported || cap.encSw);
			const canDec = !!cap && (selectedMode === 'prefer-hardware' ? cap.decSupported : cap.decSupported || cap.decSw);
			if ((needsEnc && !canEnc) || (needsDec && !canDec)) {
				setStatusBanner('warn', `⚠️ <strong>${selectedCodec.toUpperCase()}</strong> is not supported for this pipeline in this Safari environment. Select <strong>H.264</strong> or <strong>HEVC</strong>.`, true);
				if (runBtn) runBtn.disabled = true;
				return;
			}
		}

		if (selectedCodec === 'hevc' && selectedMode === 'prefer-software' && capabilityProbed) {
			const hevcCap = codecCapabilities.hevc;
			const needsEnc = selectedPipeline !== 'decode';
			const needsDec = selectedPipeline !== 'encode';
			if ((needsEnc && !hevcCap.encSw) || (needsDec && !hevcCap.decSw)) {
				setStatusBanner('warn', '⚠️ <strong>HEVC Software CPU</strong> is not supported in this browser for the selected pipeline. Switch to <strong>Hardware</strong>.', true);
				if (runBtn) runBtn.disabled = true;
				return;
			}
		}

		if (runBtn) runBtn.disabled = false;

		const codecName = selectedCodec === 'avc' ? 'H.264' : selectedCodec.toUpperCase();
		if (capabilityProbed) {
			const cap = codecCapabilities[selectedCodec];
			if (cap) {
				if (selectedPipeline !== 'decode' && selectedMode === 'prefer-hardware') {
					if (!cap.encSupported) {
						setStatusBanner('warn', `⚠️ <strong>${codecName} HW-preferred Encode</strong> unsupported at this profile. Switch to <strong>Decode</strong> or <strong>Software</strong>.`, true);
						return;
					}
					if (cap.encHw === 'sw') {
						setStatusBanner('warn', `⚠️ <strong>${codecName} Encode</strong>: MediaCapabilities reports no power-efficient HW path (likely software fallback).`, true);
						return;
					}
				}
				if (selectedPipeline !== 'encode' && selectedMode === 'prefer-hardware') {
					if (!cap.decSupported) {
						setStatusBanner('warn', `⚠️ <strong>${codecName} HW-preferred Decode</strong> unsupported at this profile. Switch Engine to <strong>Software</strong>.`, true);
						return;
					}
					if (cap.decHw === 'sw') {
						setStatusBanner('warn', `⚠️ <strong>${codecName} Decode</strong>: MediaCapabilities reports no power-efficient HW path (likely software fallback).`, true);
						return;
					}
				}
			}
		}

		if (customClipScaleNote && selectedScene === 'custom') {
			setStatusBanner('warn', customClipScaleNote);
			return;
		}
		setStatusBanner('hidden', '');
	}

	function setPipeline(mode: 'loopback' | 'encode' | 'decode') {
		stopPlayback();
		selectedPipeline = mode;
		setSegmentedActive(pipelineSegBtns, 'data-pipeline', mode);
		if (decPlaceholder && !decCanvas?.getAttribute('data-has-frame')) {
			decPlaceholder.style.display = 'flex';
			decPlaceholder.innerHTML = '<span>Awaiting verification run... Click &ldquo;Start&rdquo; to test.</span>';
		}
		updateStatusHint();
	}

	function updateFooterSourceInfo() {
		const labelEl = document.getElementById('codec-footer-source-label');
		const detailEl = document.getElementById('codec-footer-source-detail');
		if (!labelEl || !detailEl) return;

		if (selectedScene === '1080p') {
			labelEl.textContent = 'Charge (2022)';
			detailEl.innerHTML = '1080p excerpt by Blender Studio (<a href="https://studio.blender.org/films/charge/" target="_blank" rel="noopener noreferrer">Source</a> &middot; <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>)';
		} else if (selectedScene === '4k') {
			labelEl.textContent = 'Chief Morale Officer';
			detailEl.textContent = '3840\u00d72160 UHD Master';
		} else if (selectedScene === 'smpte') {
			labelEl.textContent = 'SMPTE BT.709';
			detailEl.textContent = '1920\u00d71080 Procedural Calibration Pattern';
		} else {
			labelEl.textContent = customFileName || 'Custom Clip';
			detailEl.textContent = 'Local file (in browser)';
		}
	}

	function setScene(scene: '4k' | '1080p' | 'smpte' | 'custom') {
		stopPlayback();
		const activeBlobKey = scene === '4k' || scene === '1080p' ? scene : undefined;
		abortBlobFetches(activeBlobKey);
		revokeNonActiveSceneBlobs(activeBlobKey);

		selectedScene = scene;
		if (scene !== 'custom') customClipScaleNote = '';
		updateFooterSourceInfo();
		setSegmentedActive(sceneSegBtns, 'data-scene', scene);

		closeBitmaps(sourceBitmaps);
		sourceBitmaps = [];
		sourceSceneLoaded = '';
		sourceStartFrameLoaded = -1;
		closeBitmaps(decodedBitmaps);
		decodedBitmaps = [];
		decodedSceneLoaded = '';
		decodedStartFrameLoaded = -1;
		processedStartFrameLoaded = -1;
		sparklineChunks = [];
		frameQualityMetrics = [];
		avgPsnr = 0;
		avgSsim = 0;
		lastRunSummary = '';
		lastRunSummaryTitle = '';
		lastEncFpsHtml = '';
		lastDecFpsHtml = '';
		setRunSummary(`Window ${rangeStartFrame + 1}\u2013${rangeStartFrame + TEST_WINDOW_FRAMES}`, 'neutral', 'Active 24-frame benchmark window (Drag bracket to move)');
		drawGopSparkline();
		if (metricQuality) metricQuality.innerHTML = '-- <span class="webgpu-tile-sub">dB</span>';

		if (decCanvas) {
			decCanvas.removeAttribute('data-has-frame');
			decCanvas.getContext('2d')?.clearRect(0, 0, decCanvas.width, decCanvas.height);
		}
		if (decPlaceholder) {
			decPlaceholder.style.display = 'flex';
			decPlaceholder.innerHTML = '<span>Awaiting verification run... Click &ldquo;Start&rdquo; to test.</span>';
		}

		if (metricEncFps) metricEncFps.innerHTML = '-- <span class="webgpu-tile-sub">FPS</span>';
		if (metricDecFps) metricDecFps.innerHTML = '-- <span class="webgpu-tile-sub">FPS</span>';
		if (metricRatio) {
			metricRatio.innerHTML = '-- &rarr; --';
			metricRatio.title = '';
		}

		const { width: targetW, height: targetH } = getProbeDimensions();
		if (decCanvas) {
			decCanvas.width = targetW;
			decCanvas.height = targetH;
		}
		if (srcCanvas) {
			srcCanvas.width = targetW;
			srcCanvas.height = targetH;
		}
		currentFrameIdx = 0;

		if (scene === 'smpte') {
			if (srcVideo) {
				srcVideo.pause();
				srcVideo.classList.add('hidden');
			}
			if (srcCanvas) {
				srcCanvas.classList.remove('hidden');
				const ctx = srcCanvas.getContext('2d');
				if (ctx) drawSmpteScene(ctx, srcCanvas.width, srcCanvas.height, rangeStartFrame, 60);
			}
			syncTimelineUI(0);
		} else if (scene === 'custom') {
			srcCanvas?.classList.add('hidden');
			if (srcVideo && customVideoUrl) {
				srcVideo.classList.remove('hidden');
				if (srcVideo.src !== customVideoUrl) setVideoDirectSrc(customVideoUrl);
				if (srcVideo.readyState >= 1) srcVideo.currentTime = (rangeStartFrame + 0.5) / 24;
			}
			syncTimelineUI(0);
		} else {
			srcCanvas?.classList.add('hidden');
			if (srcVideo) {
				srcVideo.classList.remove('hidden');
				loadVideoForScene(scene);
				if (srcVideo.readyState >= 1) srcVideo.currentTime = (rangeStartFrame + 0.5) / 24;
			}
			syncTimelineUI(0);
		}
		void probeCodecCapabilities();
		updateStatusHint();
	}

	function openCodecModal(defaultPipeline?: 'loopback' | 'encode' | 'decode') {
		options.onBeforeOpen?.();
		if (srcVideo) {
			srcVideo.preload = 'auto';
		}
		if (defaultPipeline) setPipeline(defaultPipeline);
		codecModal?.classList.remove('hidden');
		openModalFocus(codecModal, runBtn || codecCloseBtn);
		document.documentElement.style.overflow = 'hidden';
		document.body.style.overflow = 'hidden';
		syncSparklineSize();
		setScene(selectedScene);
		updateStatusHint();
		updateLoupePills();
		pushModalHistory('codec-modal', closeCodecModal, () => {
			if (capPopover && !capPopover.classList.contains('hidden')) {
				setCapPopoverOpen(false);
				return true;
			}
			const fsEl = getFullscreenElement();
			if (fsEl && codecModal?.contains(fsEl)) {
				void exitAnyFullscreen(codecModal);
				return true;
			}
			const curPinBtn = document.getElementById('codec-pin-btn');
			if (curPinBtn?.classList.contains('active')) {
				curPinBtn.click();
				return true;
			}
			if (codecModal?.classList.contains('is-maximized')) {
				updateMaximizeUi(false);
				return true;
			}
			return false;
		});
	}
	openCodecModalFn = openCodecModal;

	codecCloseBtn?.addEventListener('click', closeCodecModal);
	codecBackdrop?.addEventListener('click', closeCodecModal);

	pipelineSegBtns.forEach((btn) => {
		btn.onclick = () => {
			if (isRunning) return;
			setPipeline((btn.getAttribute('data-pipeline') as 'loopback' | 'encode' | 'decode') || 'loopback');
		};
	});

	codecSegBtns.forEach((btn) => {
		btn.onclick = () => {
			if (isRunning) return;
			const c = (btn.getAttribute('data-codec') as 'avc' | 'vp9' | 'av1' | 'hevc') || 'avc';
			selectedCodec = c;
			setSegmentedActive(codecSegBtns, 'data-codec', c);
			updateStatusHint();
		};
	});

	engineSegBtns.forEach((btn) => {
		btn.onclick = () => {
			if (isRunning) return;
			const m = (btn.getAttribute('data-mode') as 'prefer-hardware' | 'prefer-software') || 'prefer-hardware';
			selectedMode = m;
			setSegmentedActive(engineSegBtns, 'data-mode', m);
			updateStatusHint();
			updateLoupePills();
		};
	});

	qualitySegBtns.forEach((btn) => {
		btn.onclick = () => {
			if (isRunning) return;
			const q = (btn.getAttribute('data-quality') as 'high' | 'med' | 'low') || 'med';
			selectedQuality = q;
			setSegmentedActive(qualitySegBtns, 'data-quality', q);
			void probeCodecCapabilities();
			updateStatusHint();
		};
	});

	sceneSegBtns.forEach((btn) => {
		btn.onclick = () => {
			if (isRunning) return;
			const s = (btn.getAttribute('data-scene') as '4k' | '1080p' | 'smpte' | 'custom') || '1080p';
			if (s === 'custom') {
				// Always reset file input so selecting the same or a new custom clip fires change cleanly
				if (customFileInput) {
					customFileInput.value = '';
					customFileInput.click();
				}
			} else {
				setScene(s);
			}
		};
	});

	// --- Unified WebCodecs Encode / Decode Helper ---
	async function encodeFrames(
		width: number,
		height: number,
		fps: number,
		totalFrames: number,
		frameIntervalUs: number,
		chosenCodec: string,
		bitrate: number,
		latencyMode: 'quality' | 'realtime',
		bitrateMode: 'variable' | 'constant',
		hwMode: 'prefer-hardware' | 'prefer-software',
		frames: ImageBitmap[],
		scene: '4k' | '1080p' | 'smpte' | 'custom',
		startFrame: number,
		runId: number
	) {
		const encodedChunks: EncodedVideoChunk[] = [];
		const localSparklineChunks: Array<{ type: 'key' | 'delta'; size: number; timestamp: number }> = [];
		let decoderConfig: VideoDecoderConfig | null = null;
		let totalChunkBytes = 0;
		let encError: Error | null = null;

		const encoder = new VideoEncoder({
			output: (chunk, metadata) => {
				if (runId !== activeRunId) return;
				totalChunkBytes += chunk.byteLength;
				encodedChunks.push(chunk);
				localSparklineChunks.push({
					type: chunk.type,
					size: chunk.byteLength,
					timestamp: chunk.timestamp,
				});
				if (metadata?.decoderConfig && !decoderConfig) {
					decoderConfig = metadata.decoderConfig;
				}
			},
			error: (err) => {
				encError = err instanceof Error ? err : new Error(String(err));
			},
		});
		activeEncoder = encoder;

		let encDuration = 1;
		try {
			encoder.configure({
				codec: chosenCodec,
				width,
				height,
				bitrate,
				framerate: fps,
				latencyMode,
				bitrateMode,
				hardwareAcceleration: hwMode,
			});

			const waitForQueue = async () => {
				const waitStart = performance.now();
				while (
					encoder.encodeQueueSize >= 6 &&
					encoder.state === 'configured' &&
					!encError &&
					runId === activeRunId
				) {
					if (performance.now() - waitStart > QUEUE_STALL_TIMEOUT_MS) {
						encError = new Error('Encoder queue stalled waiting for frame output');
						break;
					}
					await new Promise((r) => setTimeout(r, 2));
				}
			};

			const encStartTime = performance.now();
			if (scene === 'smpte') {
				const offCanvas =
					typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
				offCanvas.width = width;
				offCanvas.height = height;
				const offCtx = offCanvas.getContext('2d')!;
				for (let i = 0; i < totalFrames; i++) {
					if (encError || runId !== activeRunId || encoder.state !== 'configured') break;
					await waitForQueue();
					if (encError || runId !== activeRunId || encoder.state !== 'configured') break;
					drawSmpteScene(offCtx, width, height, startFrame + i, 60);
					const frame = new VideoFrame(offCanvas, {
						timestamp: i * frameIntervalUs,
						duration: frameIntervalUs,
					});
					try {
						encoder.encode(frame, { keyFrame: i === 0 });
					} finally {
						frame.close();
					}
				}
			} else {
				for (let i = 0; i < totalFrames; i++) {
					if (encError || runId !== activeRunId || encoder.state !== 'configured') break;
					await waitForQueue();
					if (encError || runId !== activeRunId || encoder.state !== 'configured') break;
					const frame = new VideoFrame(frames[i], {
						timestamp: i * frameIntervalUs,
						duration: frameIntervalUs,
					});
					try {
						encoder.encode(frame, { keyFrame: i === 0 });
					} finally {
						frame.close();
					}
				}
			}

			if (runId === activeRunId && !encError && encoder.state === 'configured') {
				await encoder.flush();
			}
			const encEndTime = performance.now();
			encDuration = Math.max(1, encEndTime - encStartTime);
		} finally {
			if (activeEncoder === encoder) activeEncoder = null;
			try { if (encoder.state !== 'closed') encoder.close(); } catch {}
		}
		if (encError && runId === activeRunId) throw encError;

		return {
			encodedChunks,
			sparklineChunks: localSparklineChunks,
			decoderConfig,
			totalChunkBytes,
			encDuration,
		};
	}

	async function decodeChunks(
		width: number,
		height: number,
		totalFrames: number,
		frameIntervalUs: number,
		chosenCodec: string,
		hwMode: 'prefer-hardware' | 'prefer-software',
		encodedChunks: EncodedVideoChunk[],
		decoderConfig: VideoDecoderConfig | null,
		runId: number
	): Promise<{ decDuration: number; decodedBitmaps: ImageBitmap[] }> {
		const localDecoded: ImageBitmap[] = new Array(totalFrames);

		const decOffCanvas =
			typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
		decOffCanvas.width = width;
		decOffCanvas.height = height;
		const decOffCtx = decOffCanvas.getContext('2d');
		const decBmpPromises: Promise<void>[] = [];
		let decError: Error | null = null;

		const decoder = new VideoDecoder({
			output: (videoFrame) => {
				if (runId !== activeRunId) {
					try { videoFrame.close(); } catch {}
					return;
				}
				const fIdx = Math.min(totalFrames - 1, Math.max(0, Math.round(videoFrame.timestamp / frameIntervalUs)));
				if ('transferToImageBitmap' in decOffCanvas && decOffCtx) {
					try {
						decOffCtx.drawImage(videoFrame, 0, 0, width, height);
						const bmp = (decOffCanvas as any).transferToImageBitmap() as ImageBitmap;
						if (runId !== activeRunId) {
							try { bmp.close(); } catch {}
							return;
						}
						try { localDecoded[fIdx]?.close(); } catch {}
						localDecoded[fIdx] = bmp;
					} finally {
						try { videoFrame.close(); } catch {}
					}
				} else {
					// Keep VideoFrame owned by async createImageBitmap to avoid shared-canvas overwrite race on Safari
					const p = createImageBitmap(videoFrame, { resizeWidth: width, resizeHeight: height })
						.then((bmp) => {
							if (runId !== activeRunId) {
								try { bmp.close(); } catch {}
								return;
							}
							try { localDecoded[fIdx]?.close(); } catch {}
							localDecoded[fIdx] = bmp;
						})
						.catch(() => {})
						.finally(() => {
							try { videoFrame.close(); } catch {}
						});
					decBmpPromises.push(p);
				}
			},
			error: (err) => {
				decError = err instanceof Error ? err : new Error(String(err));
			},
		});
		activeDecoder = decoder;

		const decConfig: VideoDecoderConfig = decoderConfig
			? { ...decoderConfig, hardwareAcceleration: hwMode }
			: { codec: chosenCodec, codedWidth: width, codedHeight: height, hardwareAcceleration: hwMode };

		let decDuration = 1;
		try {
			decoder.configure(decConfig);
			const waitForQueue = async () => {
				const waitStart = performance.now();
				while (
					decoder.decodeQueueSize >= 6 &&
					decoder.state === 'configured' &&
					!decError &&
					runId === activeRunId
				) {
					if (performance.now() - waitStart > QUEUE_STALL_TIMEOUT_MS) {
						decError = new Error('Decoder queue stalled waiting for frame output');
						break;
					}
					await new Promise((r) => setTimeout(r, 2));
				}
			};

			const decStartTime = performance.now();
			for (const chunk of encodedChunks) {
				if (decError || runId !== activeRunId || decoder.state !== 'configured') break;
				await waitForQueue();
				if (decError || runId !== activeRunId || decoder.state !== 'configured') break;
				decoder.decode(chunk);
			}
			if (runId === activeRunId && !decError && decoder.state === 'configured') {
				await decoder.flush();
			}
			if (decBmpPromises.length > 0) await Promise.all(decBmpPromises);
			const decEndTime = performance.now();
			decDuration = Math.max(1, decEndTime - decStartTime);
		} finally {
			if (activeDecoder === decoder) activeDecoder = null;
			try { if (decoder.state !== 'closed') decoder.close(); } catch {}
		}

		if (runId !== activeRunId) {
			closeBitmaps(localDecoded);
			return { decDuration: 0, decodedBitmaps: [] };
		}
		if (decError) {
			closeBitmaps(localDecoded);
			throw decError;
		}

		// Safely duplicate missing trailing/B-frame gaps via fresh ImageBitmap clone so close() never double-frees
		for (let i = 0; i < totalFrames; i++) {
			if (runId !== activeRunId) {
				closeBitmaps(localDecoded);
				return { decDuration: 0, decodedBitmaps: [] };
			}
			if (!localDecoded[i] && i > 0 && localDecoded[i - 1]) {
				try {
					const clone = await createImageBitmap(localDecoded[i - 1]);
					if (runId !== activeRunId) {
						try { clone.close(); } catch {}
						closeBitmaps(localDecoded);
						return { decDuration: 0, decodedBitmaps: [] };
					}
					localDecoded[i] = clone;
				} catch {}
			}
		}

		return { decDuration, decodedBitmaps: localDecoded };
	}

	async function runVerification() {
		if (isRunning) return;
		if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') {
			setStatusBanner('warn', 'WebCodecs VideoEncoder/Decoder API not available in this browser.');
			return;
		}

		stopPlayback();
		const runId = ++activeRunId;
		isRunning = true;
		if (runBtn) runBtn.disabled = true;
		const btnLabel = document.getElementById('codec-btn-label');
		if (btnLabel) btnLabel.textContent = 'Testing...';

		closeBitmaps(decodedBitmaps);
		decodedBitmaps = [];
		decodedStartFrameLoaded = -1;
		decodedSceneLoaded = '';
		lastEncFpsHtml = '';
		lastDecFpsHtml = '';
		decCanvas?.removeAttribute('data-has-frame');

		const runScene = selectedScene;
		const runStartFrame = rangeStartFrame;

		try {
			const isMobileDevice = isMobileOrTabletDevice();
			let width = 1920;
			let height = 1080;
			customClipScaleNote = '';

			if (runScene === 'custom' && srcVideo) {
				await ensureVideoReady();
				if (runId !== activeRunId) return;
				const rawW = srcVideo.videoWidth || 1920;
				const rawH = srcVideo.videoHeight || 1080;
				const maxW = isMobileDevice ? 1920 : 3840;
				const maxH = isMobileDevice ? 1080 : 2160;
				const scale = Math.min(1, maxW / Math.max(1, rawW), maxH / Math.max(1, rawH));
				width = Math.max(2, Math.round(rawW * scale) & ~1);
				height = Math.max(2, Math.round(rawH * scale) & ~1);
				if (scale < 1) {
					customClipScaleNote = `Scaled ${rawW}×${rawH} clip to ${width}×${height} (${isMobileDevice ? 'mobile' : '4K UHD'} cap).`;
				}
			} else if (runScene === '4k') {
				width = isMobileDevice ? 1920 : 3840;
				height = isMobileDevice ? 1080 : 2160;
			}

			const isHighRes = width > 1920 || height > 1080;
			const fps = 24;
			const totalFrames = TEST_WINDOW_FRAMES;
			const frameIntervalUs = 41667;

			let codecCandidates = isHighRes
				? ['avc1.640033', 'avc1.4d0033', 'avc1.640034']
				: ['avc1.640028', 'avc1.4d0028', 'avc1.420028'];
			if (selectedCodec === 'vp9') {
				codecCandidates = isHighRes ? ['vp09.00.51.08', 'vp09.00.50.08'] : ['vp09.00.40.08', 'vp09.00.41.08'];
			} else if (selectedCodec === 'av1') {
				codecCandidates = isHighRes ? ['av01.0.12M.08', 'av01.0.13M.08'] : ['av01.0.08M.08', 'av01.0.05M.08'];
			} else if (selectedCodec === 'hevc') {
				codecCandidates = isHighRes
					? ['hvc1.1.6.L150.B0', 'hev1.1.6.L150.B0', 'hvc1.1.6.L153.B0', 'hev1.1.6.L153.B0']
					: ['hvc1.1.6.L120.B0', 'hev1.1.6.L120.B0', 'hvc1.1.6.L93.B0', 'hev1.1.6.L93.B0'];
			}

			const { bitrate, latencyMode, bitrateMode } = getQualityProfile(isHighRes);

			if (!decCanvas) throw new Error('Decoded canvas not found');
			decCanvas.width = width;
			decCanvas.height = height;

			let chosenCodec = codecCandidates[0];
			let encPrepMode: 'prefer-hardware' | 'prefer-software' = selectedMode;

			if (selectedPipeline !== 'decode') {
				let encSupported = false;
				for (const c of codecCandidates) {
					try {
						const res = await VideoEncoder.isConfigSupported({
							codec: c,
							width,
							height,
							bitrate,
							framerate: fps,
							latencyMode,
							bitrateMode,
							hardwareAcceleration: selectedMode,
						});
						if (runId !== activeRunId) return;
						if (res?.supported) {
							chosenCodec = c;
							encSupported = true;
							break;
						}
					} catch {}
				}
				if (!encSupported) {
					if (selectedCodec === 'hevc' && selectedMode === 'prefer-software') {
						throw new Error('HEVC software fallback is not supported in this browser for the requested profile (try Hardware).');
					}
					const codecLabel = selectedCodec === 'avc' ? 'H.264' : selectedCodec.toUpperCase();
					if (selectedMode === 'prefer-hardware') {
						throw new Error(`${codecLabel} HW-preferred Encode is not available on this GPU. Switch to "Decode" or "Software".`);
					}
					throw new Error(`${codecLabel} Encoder not supported with Software Fallback`);
				}
			}

			if (selectedPipeline !== 'encode') {
				let decSupported = false;
				for (const c of codecCandidates) {
					try {
						const res = await VideoDecoder.isConfigSupported({
							codec: c,
							codedWidth: width,
							codedHeight: height,
							hardwareAcceleration: selectedMode,
						});
						if (runId !== activeRunId) return;
						if (res?.supported) {
							chosenCodec = c;
							decSupported = true;
							break;
						}
					} catch {}
				}
				if (!decSupported) {
					throw new Error(`${selectedCodec.toUpperCase()} Decoder not supported with ${selectedMode === 'prefer-hardware' ? 'Preferred HW' : 'Software Fallback'}`);
				}

				// In decode-only mode, verify encoder can actually generate the bitstream (falling back to SW prep if HW encode unavailable)
				if (selectedPipeline === 'decode') {
					let canPrepHw = false;
					if (selectedMode === 'prefer-hardware') {
						try {
							const res = await VideoEncoder.isConfigSupported({
								codec: chosenCodec,
								width,
								height,
								bitrate,
								framerate: fps,
								latencyMode,
								bitrateMode,
								hardwareAcceleration: 'prefer-hardware',
							});
							if (runId !== activeRunId) return;
							canPrepHw = !!res?.supported;
						} catch {}
					}
					if (!canPrepHw) {
						encPrepMode = 'prefer-software';
						const swRes = await VideoEncoder.isConfigSupported({
							codec: chosenCodec,
							width,
							height,
							bitrate,
							framerate: fps,
							latencyMode,
							bitrateMode,
							hardwareAcceleration: 'prefer-software',
						}).catch(() => null);
						if (runId !== activeRunId) return;
						if (!swRes?.supported) {
							throw new Error(`Browser cannot synthesize ${selectedCodec.toUpperCase()} bitstream locally for Decode test.`);
						}
					}
				}
			}

			if (customClipScaleNote) setStatusBanner('warn', customClipScaleNote);
			else setStatusBanner('hidden', '');
			setRunSummary(`Extracting ${runScene.toUpperCase()}…`, 'neutral', `Extracting ${runScene.toUpperCase()} reference frames...`);
			const frames = await ensureSourceFrames(isHighRes, width, height, runId, runScene, runStartFrame);
			if (!isRunning || runId !== activeRunId) return;

			srcVideo?.classList.add('hidden');
			if (srcCanvas) {
				srcCanvas.classList.remove('hidden');
				srcCanvas.width = width;
				srcCanvas.height = height;
				const ctx = srcCanvas.getContext('2d');
				if (ctx) {
					if (runScene === 'smpte') drawSmpteScene(ctx, width, height, runStartFrame, 60);
					else if (frames[0]) ctx.drawImage(frames[0], 0, 0, width, height);
				}
			}

			const pipeVerb = selectedPipeline === 'encode' ? 'encoder' : selectedPipeline === 'decode' ? 'decoder' : 'encode & decode';
			setRunSummary(`Benchmarking ${selectedCodec.toUpperCase()}…`, 'neutral', `Benchmarking ${selectedCodec.toUpperCase()} ${selectedMode === 'prefer-hardware' ? 'preferred HW' : 'software CPU'} ${pipeVerb}...`);
			if (selectedPipeline !== 'encode' && decPlaceholder) decPlaceholder.style.display = 'none';

			const encResult = await encodeFrames(
				width,
				height,
				fps,
				totalFrames,
				frameIntervalUs,
				chosenCodec,
				bitrate,
				latencyMode,
				bitrateMode,
				selectedPipeline === 'decode' ? encPrepMode : selectedMode,
				frames,
				runScene,
				runStartFrame,
				runId
			);
			if (runId !== activeRunId) return;

			let decDuration = 0;
			let nextDecodedBitmaps: ImageBitmap[] = [];
			if (selectedPipeline !== 'encode') {
				const decResult = await decodeChunks(
					width,
					height,
					totalFrames,
					frameIntervalUs,
					chosenCodec,
					selectedMode,
					encResult.encodedChunks,
					encResult.decoderConfig,
					runId
				);
				if (runId !== activeRunId) {
					closeBitmaps(decResult.decodedBitmaps);
					return;
				}
				decDuration = decResult.decDuration;
				nextDecodedBitmaps = decResult.decodedBitmaps;
				decodedBitmaps = nextDecodedBitmaps;
				decCanvas.setAttribute('data-has-frame', 'true');
				if (decPlaceholder) decPlaceholder.style.display = 'none';
			} else if (decPlaceholder) {
				decPlaceholder.style.display = 'flex';
				decPlaceholder.innerHTML = '<span>Encoding benchmark complete. Select &ldquo;Both&rdquo; or &ldquo;Decode&rdquo; to view reconstructed frames.</span>';
			}

			sparklineChunks = encResult.sparklineChunks;

			const encFps = Math.round(totalFrames / (encResult.encDuration / 1000));
			const encLatency = (encResult.encDuration / totalFrames).toFixed(1);
			const decFps = decDuration ? Math.round(totalFrames / (decDuration / 1000)) : 0;
			const decLatency = decDuration ? (decDuration / totalFrames).toFixed(1) : '0.0';

			const rawBytes = width * height * 1.5 * totalFrames;
			const kbSize = encResult.totalChunkBytes / 1024;
			const mbSize = kbSize / 1024;
			const displaySize = mbSize >= 1.0 ? `${mbSize.toFixed(1)} MB` : `${kbSize.toFixed(0)} KB`;
			const bitrateMbps = ((encResult.totalChunkBytes * 8) / ((totalFrames / fps) * 1_000_000)).toFixed(1);
			const rawMb = Math.round(rawBytes / (1024 * 1024));
			const ratioX = Math.round(rawBytes / Math.max(1, encResult.totalChunkBytes));
			const engineTag = selectedMode === 'prefer-hardware' ? 'HW (req)' : 'CPU';

			lastEncFpsHtml =
				selectedPipeline === 'decode'
					? `Bypassed <span class="webgpu-tile-sub">(${encPrepMode === 'prefer-hardware' ? 'HW Prep' : 'SW Prep'})</span>`
					: `${encFps.toLocaleString()} <span class="webgpu-tile-sub">FPS (${encLatency} ms · ${engineTag})</span>`;
			lastDecFpsHtml =
				selectedPipeline === 'encode'
					? 'Bypassed <span class="webgpu-tile-sub">(Encode Only)</span>'
					: `${decFps.toLocaleString()} <span class="webgpu-tile-sub">FPS (${decLatency} ms · ${engineTag})</span>`;

			if (metricEncFps) metricEncFps.innerHTML = lastEncFpsHtml;
			if (metricDecFps) metricDecFps.innerHTML = lastDecFpsHtml;
			if (selectedPipeline === 'encode' && metricQuality) {
				metricQuality.innerHTML = 'Bypassed <span class="webgpu-tile-sub">(Encode Only)</span>';
			}
			if (metricRatio) {
				const inSize = getInputFileSize();
				metricRatio.innerHTML = `${inSize} &rarr; ${displaySize}`;
				metricRatio.title =
					runScene === 'smpte'
						? `Input: Procedural vector canvas (24-frame window, 0 KB network download) → Transcoded output: ${displaySize} (${bitrateMbps} Mbps bitstream at 24 fps). Uncompressed 24-frame YUV 4:2:0 raster in RAM: ${rawMb} MB.`
						: `Input clip size: ${inSize} (testing 24-frame window) → Transcoded output: ${displaySize} (${bitrateMbps} Mbps average bitstream at 24 fps). Uncompressed 24-frame YUV 4:2:0 raster: ${rawMb} MB (${ratioX}:1 reduction).`;
			}

			const totalMs =
				selectedPipeline === 'encode'
					? encResult.encDuration.toFixed(0)
					: selectedPipeline === 'decode'
						? decDuration.toFixed(0)
						: (encResult.encDuration + decDuration).toFixed(0);
			lastRunSummary = `✓ ${totalMs} ms · ${bitrateMbps} Mbps`;
			lastRunSummaryTitle =
				selectedPipeline === 'encode'
					? `Encoded ${totalFrames} frames in ${encResult.encDuration.toFixed(0)} ms · ${encFps.toLocaleString()} FPS (${engineTag}) · ${bitrateMbps} Mbps`
					: selectedPipeline === 'decode'
						? `Decoded ${totalFrames} frames in ${decDuration.toFixed(0)} ms · ${decFps.toLocaleString()} FPS (${engineTag}) · ${bitrateMbps} Mbps`
						: `Verified ${totalFrames} frames in ${totalMs} ms · ${encFps.toLocaleString()} FPS enc / ${decFps.toLocaleString()} FPS dec · ${bitrateMbps} Mbps`;
			if (customClipScaleNote) setStatusBanner('warn', customClipScaleNote);
			else setStatusBanner('hidden', '');
			setRunSummary(lastRunSummary, 'success', lastRunSummaryTitle);

			processedStartFrameLoaded = runStartFrame;
			decodedStartFrameLoaded = selectedPipeline === 'encode' ? -1 : runStartFrame;
			decodedSceneLoaded = selectedPipeline === 'encode' ? '' : runScene;
			currentFrameIdx = 0;
			if (selectedPipeline !== 'encode') {
				void computeAllQualityMetrics(totalFrames, width, height, runId, runScene, runStartFrame).catch(() => {});
			}
			drawGopSparkline();
			syncTimelineUI(0);
			startPlayback(false);
		} catch (err: any) {
			if (runId !== activeRunId) return;
			setStatusBanner('warn', `Verification Notice: ${err?.message || 'Codec profile unsupported'}.`);
			setRunSummary(`Window ${rangeStartFrame + 1}\u2013${rangeStartFrame + TEST_WINDOW_FRAMES}`, 'neutral', 'Active 24-frame benchmark window (Drag bracket to move)');
			if (decodedBitmaps.length < TEST_WINDOW_FRAMES && selectedScene !== 'smpte') {
				srcCanvas?.classList.add('hidden');
				srcVideo?.classList.remove('hidden');
			}
		} finally {
			if (runId === activeRunId) {
				isRunning = false;
				if (runBtn) runBtn.disabled = false;
				const labelEl = document.getElementById('codec-btn-label');
				if (labelEl) labelEl.textContent = 'Start';
			}
		}
	}

	runBtn?.addEventListener('click', runVerification);

	if (!codecGlobalListenersBound) {
		codecGlobalListenersBound = true;

		const onCodecFullscreenChange = () => {
			const modal = document.getElementById('codec-applet-modal');
			if (!modal || modal.classList.contains('hidden')) return;
			const fsEl = getFullscreenElement();
			if (fsEl === modal) {
				codecNativeFsActive = true;
				updateMaximizeUi(true);
			} else if (codecNativeFsActive && !fsEl) {
				codecNativeFsActive = false;
				updateMaximizeUi(false);
			}
		};
		document.addEventListener('fullscreenchange', onCodecFullscreenChange);
		document.addEventListener('webkitfullscreenchange', onCodecFullscreenChange);
		document.addEventListener('mozfullscreenchange', onCodecFullscreenChange);
		document.addEventListener('MSFullscreenChange', onCodecFullscreenChange);

		window.addEventListener('pagehide', () => {
			activeRunId++;
			closeActiveCodecs();
			stopPlayback();
		});

		window.addEventListener('keydown', (e) => {
			if (e.ctrlKey || e.metaKey || e.altKey) return;
			const modal = document.getElementById('codec-applet-modal');
			if (!modal || modal.classList.contains('hidden')) return;

			if (
				e.target instanceof HTMLInputElement ||
				e.target instanceof HTMLTextAreaElement ||
				e.target instanceof HTMLSelectElement ||
				(e.target instanceof HTMLElement && e.target.isContentEditable)
			) {
				return;
			}
			if (e.code === 'Space') {
				if (e.target instanceof HTMLElement && e.target.closest('button, a, [role="button"]')) return;
				e.preventDefault();
				togglePlayback();
			} else if (e.code === 'ArrowLeft') {
				e.preventDefault();
				stopPlayback();
				seekToFrame(currentFrameIdx - 1);
			} else if (e.code === 'ArrowRight') {
				e.preventDefault();
				stopPlayback();
				seekToFrame(currentFrameIdx + 1);
			} else if (e.code === 'KeyP') {
				e.preventDefault();
				if (isLoupePinned) setLoupePinned(false);
				else setLoupePinned(true, lastNormX ?? 0.5, lastNormY ?? 0.5);
			}
		});
	}
}
