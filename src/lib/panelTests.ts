export type PanelTestGroupId = 'pixels' | 'dimming' | 'calibration';

export type PanelTestPattern =
	| 'solid'
	| 'checkerboard'
	| 'checkerboard-lg'
	| 'moving-rect'
	| 'loopy-circles'
	| 'starfield'
	| 'subtitle-bloom'
	| 'zone-sweep'
	| 'abl-stepper'
	| 'gradients'
	| 'clipping-steps'
	| 'chroma-444'
	| 'subpixel-fringing'
	| 'pixel-inversion'
	| 'gamma-check'
	| 'wide-gamut'
	| 'geometry-frame';

export interface PanelTestGroup {
	id: PanelTestGroupId;
	label: string;
}

export interface PanelTestMode {
	id: string;
	name: string;
	menuLabel?: string;
	group: PanelTestGroupId;
	color: string;
	pattern: PanelTestPattern;
	swatchClass?: string;
	rectW?: number;
	rectH?: number;
}

export const PANEL_TEST_GROUPS: readonly PanelTestGroup[] = [
	{ id: 'pixels', label: 'Pixels & Uniformity' },
	{ id: 'dimming', label: 'Local Dimming & OLED' },
	{ id: 'calibration', label: 'Signal & Calibration' }
];

export const PANEL_TEST_MODES: readonly PanelTestMode[] = [
	// Pixels & Uniformity
	{ id: 'black', name: 'Pure Black (Stuck / Bright Pixel Check)', menuLabel: 'Pure Black (Stuck / Bright)', group: 'pixels', color: '#000000', pattern: 'solid' },
	{ id: 'white', name: 'Pure White (Dead Dark Pixel & Backlight Bleed)', menuLabel: 'Pure White (Dead / Bleed)', group: 'pixels', color: '#ffffff', pattern: 'solid' },
	{ id: 'red', name: 'Pure Red (Red Subpixel Health)', menuLabel: 'Pure Red (Subpixel)', group: 'pixels', color: '#ff0000', pattern: 'solid' },
	{ id: 'green', name: 'Pure Green (Green Subpixel Health)', menuLabel: 'Pure Green (Subpixel)', group: 'pixels', color: '#00ff00', pattern: 'solid' },
	{ id: 'blue', name: 'Pure Blue (Blue Subpixel Health)', menuLabel: 'Pure Blue (Subpixel)', group: 'pixels', color: '#0000ff', pattern: 'solid' },
	{ id: 'gray-50', name: '50% Neutral Gray (Panel Uniformity & DSE)', menuLabel: '50% Gray (Uniformity / DSE)', group: 'pixels', color: '#7f7f7f', pattern: 'solid' },
	{ id: 'gray-5', name: '5% Near-Black Gray (OLED Vertical Banding & Crush)', menuLabel: '5% Near-Black (OLED Banding)', group: 'pixels', color: '#0d0d0d', pattern: 'solid' },
	{ id: 'gray-10', name: '10% Dark Gray (Uniformity & Near-Black Tint)', menuLabel: '10% Dark Gray (Near-Black Tint)', group: 'pixels', color: '#1a1a1a', pattern: 'solid' },

	// Local Dimming & OLED
	{ id: 'checker', name: 'Local Dimming (Checkerboard)', menuLabel: 'Checkerboard', group: 'dimming', color: '#000000', pattern: 'checkerboard', swatchClass: 'swatch-checker' },
	{ id: 'checker-lg', name: 'Local Dimming (Large Checkerboard)', menuLabel: 'Large Checkerboard', group: 'dimming', color: '#000000', pattern: 'checkerboard-lg', swatchClass: 'swatch-checker-lg' },
	{ id: 'moving-rect', name: 'Local Dimming (Moving White Rectangles)', menuLabel: 'Moving White Rectangles', group: 'dimming', color: '#000000', pattern: 'moving-rect', swatchClass: 'swatch-rect', rectW: 72, rectH: 48 },
	{ id: 'moving-rect-lg', name: 'Local Dimming (Large Moving White Rectangles)', menuLabel: 'Large Moving Rectangles', group: 'dimming', color: '#000000', pattern: 'moving-rect', swatchClass: 'swatch-rect-lg', rectW: 144, rectH: 96 },
	{ id: 'loopy-circles', name: 'Local Dimming (Erratic White Circles)', menuLabel: 'Erratic White Circles', group: 'dimming', color: '#000000', pattern: 'loopy-circles', swatchClass: 'swatch-loopy-circles' },
	{ id: 'starfield', name: 'Local Dimming (Moving Starfield)', menuLabel: 'Moving Starfield', group: 'dimming', color: '#000000', pattern: 'starfield', swatchClass: 'swatch-starfield' },
	{ id: 'subtitle-bloom', name: 'Local Dimming (Letterbox Subtitles)', menuLabel: 'Letterbox Subtitles', group: 'dimming', color: '#000000', pattern: 'subtitle-bloom', swatchClass: 'swatch-subtitle' },
	{ id: 'zone-sweep', name: 'Local Dimming (Zone-Count Hairline Sweep)', menuLabel: 'Zone-Count Hairline Sweep', group: 'dimming', color: '#000000', pattern: 'zone-sweep', swatchClass: 'swatch-sweep' },
	{ id: 'abl-stepper', name: 'OLED ABL / APL Stepper (5% – 100%)', menuLabel: 'OLED ABL / APL (5%–100%)', group: 'dimming', color: '#000000', pattern: 'abl-stepper', swatchClass: 'swatch-abl' },

	// Signal & Calibration
	{ id: 'gradients', name: 'Grayscale & RGB Gradients (Banding / FRC)', menuLabel: 'Gradients & Banding (RGB)', group: 'calibration', color: '#000000', pattern: 'gradients', swatchClass: 'swatch-gradients' },
	{ id: 'clipping', name: 'Black Crush & White Clipping (0–20 / 235–255)', menuLabel: 'Clipping Steps (0–20 / 235–255)', group: 'calibration', color: '#000000', pattern: 'clipping-steps', swatchClass: 'swatch-clipping' },
	{ id: 'chroma-444', name: 'Chroma 4:4:4 & 1:1 Pixel Mapping', menuLabel: 'Chroma 4:4:4 & 1:1 Mapping', group: 'calibration', color: '#000000', pattern: 'chroma-444', swatchClass: 'swatch-chroma' },
	{ id: 'subpixel-fringing', name: 'Subpixel Fringing (RGB / BGR / QD-OLED)', menuLabel: 'Subpixel Fringing (QD-OLED)', group: 'calibration', color: '#000000', pattern: 'subpixel-fringing', swatchClass: 'swatch-fringing' },
	{ id: 'pixel-inversion', name: 'Pixel Inversion & Scanline Flicker', menuLabel: 'Pixel Inversion & Scanlines', group: 'calibration', color: '#000000', pattern: 'pixel-inversion', swatchClass: 'swatch-inversion' },
	{ id: 'gamma-check', name: '2.2 Gamma & Viewing-Angle Checker', menuLabel: '2.2 Gamma & Viewing Angle', group: 'calibration', color: '#000000', pattern: 'gamma-check', swatchClass: 'swatch-gamma' },
	{ id: 'wide-gamut', name: 'Wide-Gamut Check (sRGB vs Display P3)', menuLabel: 'Wide-Gamut (sRGB vs P3)', group: 'calibration', color: '#09090b', pattern: 'wide-gamut', swatchClass: 'swatch-gamut' },
	{ id: 'geometry-frame', name: 'Geometry, Overscan & 1px Border Frame', menuLabel: 'Geometry & 1px Overscan Frame', group: 'calibration', color: '#000000', pattern: 'geometry-frame', swatchClass: 'swatch-geometry' }
];

export const STATIC_CANVAS_PATTERNS: ReadonlySet<PanelTestPattern> = new Set([
	'gradients',
	'clipping-steps',
	'chroma-444',
	'subpixel-fringing',
	'pixel-inversion',
	'gamma-check',
	'geometry-frame'
]);

export const ANIMATED_CANVAS_PATTERNS: ReadonlySet<PanelTestPattern> = new Set([
	'starfield',
	'subtitle-bloom',
	'zone-sweep',
	'abl-stepper'
]);

export const CLIPPING_BLACK_LEVELS: readonly number[] = Array.from({ length: 21 }, (_, i) => i);
export const CLIPPING_WHITE_LEVELS: readonly number[] = Array.from({ length: 21 }, (_, i) => 235 + i);
export const GAMMA_TARGETS: readonly number[] = [1.8, 2.0, 2.2, 2.4];
export const ABL_STEPS: readonly number[] = [0.05, 0.1, 0.25, 0.5, 1.0];
export const ABL_STEP_DURATION_SEC = 1.8;
export const ZONE_SWEEP_HALF_CYCLE_SEC = 8.0;

/**
 * Compute the 8-bit sRGB code value whose power-law output matches `linearLuminance`
 * for a display following `targetGamma` (default 0.5 = 1px black/white dither average).
 */
export function gammaMatchByte(targetGamma: number, linearLuminance = 0.5): number {
	if (!Number.isFinite(targetGamma) || targetGamma <= 0) return 128;
	const lum = Math.max(0, Math.min(1, linearLuminance));
	return Math.max(0, Math.min(255, Math.round(255 * Math.pow(lum, 1 / targetGamma))));
}

/**
 * Compute a centered viewport-aspect rectangle covering exact `aplFraction` area.
 */
export function computeAblRect(
	viewportW: number,
	viewportH: number,
	aplFraction: number
): { x: number; y: number; w: number; h: number } {
	const vw = Math.max(1, viewportW);
	const vh = Math.max(1, viewportH);
	const frac = Math.max(0, Math.min(1, aplFraction));
	const scale = Math.sqrt(frac);
	const w = Math.max(1, vw * scale);
	const h = Math.max(1, vh * scale);
	return {
		x: (vw - w) * 0.5,
		y: (vh - h) * 0.5,
		w,
		h
	};
}

/**
 * Compute the current ABL step index, fraction, and normalized progress within that step.
 */
export function getAblStep(elapsedSec: number): {
	index: number;
	fraction: number;
	label: string;
	progress: number;
} {
	const t = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
	const cycle = ABL_STEPS.length * ABL_STEP_DURATION_SEC;
	const pos = t % cycle;
	const index = Math.min(ABL_STEPS.length - 1, Math.floor(pos / ABL_STEP_DURATION_SEC));
	const fraction = ABL_STEPS[index];
	const progress = (pos - index * ABL_STEP_DURATION_SEC) / ABL_STEP_DURATION_SEC;
	return {
		index,
		fraction,
		label: `${Math.round(fraction * 100)}% APL`,
		progress
	};
}

/**
 * Compute the hairline sweep axis and normalized position [0..1] alternating
 * horizontal-moving vertical bar (column zones) and vertical-moving horizontal bar (row zones).
 */
export function computeZoneSweepState(elapsedSec: number): {
	axis: 'vertical' | 'horizontal';
	progress: number;
} {
	const t = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
	const fullCycle = ZONE_SWEEP_HALF_CYCLE_SEC * 2;
	const pos = t % fullCycle;
	if (pos < ZONE_SWEEP_HALF_CYCLE_SEC) {
		return { axis: 'vertical', progress: pos / ZONE_SWEEP_HALF_CYCLE_SEC };
	}
	return { axis: 'horizontal', progress: (pos - ZONE_SWEEP_HALF_CYCLE_SEC) / ZONE_SWEEP_HALF_CYCLE_SEC };
}

interface SubtitleCueDef {
	durationSec: number;
	lines: readonly string[];
}

const SUBTITLE_CUES: readonly SubtitleCueDef[] = [
	{ durationSec: 2.8, lines: ['The horizon fades completely into black.'] },
	{ durationSec: 1.0, lines: [] },
	{ durationSec: 2.2, lines: ['Wait there.'] },
	{ durationSec: 0.9, lines: [] },
	{ durationSec: 3.0, lines: ['Every bright letter spans multiple bottom zones,', 'exposing bloom into the dark letterbox bar.'] },
	{ durationSec: 1.1, lines: [] }
];

const SUBTITLE_CYCLE_SEC = SUBTITLE_CUES.reduce((sum, c) => sum + c.durationSec, 0);

/** Return the active simulated letterbox subtitle cue at `elapsedSec`. */
export function getSubtitleCue(elapsedSec: number): { lines: readonly string[]; active: boolean } {
	const t = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
	let rem = t % SUBTITLE_CYCLE_SEC;
	for (const cue of SUBTITLE_CUES) {
		if (rem < cue.durationSec) {
			return { lines: cue.lines, active: cue.lines.length > 0 };
		}
		rem -= cue.durationSec;
	}
	return { lines: [], active: false };
}

// ---------------------------------------------------------------------------
// Crisp 5x7 physical-pixel bitmap font for 4:4:4 chroma subsampling check
// ---------------------------------------------------------------------------
const BITMAP_5X7: Record<string, readonly string[]> = {
	'4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
	':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
	' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
	C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
	H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
	R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
	O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
	M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
	A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001']
};

function drawBitmapText(
	ctx: CanvasRenderingContext2D,
	text: string,
	startX: number,
	startY: number,
	pixelScale: number,
	color: string
): void {
	ctx.fillStyle = color;
	let cursorX = Math.round(startX);
	const y0 = Math.round(startY);
	const s = Math.max(1, Math.round(pixelScale));
	for (const ch of text) {
		const glyph = BITMAP_5X7[ch];
		if (glyph) {
			for (let r = 0; r < glyph.length; r++) {
				const row = glyph[r];
				for (let c = 0; c < row.length; c++) {
					if (row[c] === '1') {
						ctx.fillRect(cursorX + c * s, y0 + r * s, s, s);
					}
				}
			}
		}
		cursorX += 6 * s;
	}
}

// ---------------------------------------------------------------------------
// Canvas 2D Renderers (all take backing pixel width/height and dpr)
// ---------------------------------------------------------------------------

export function drawSubtitleBloomFrame(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number,
	elapsedSec: number
): void {
	ctx.fillStyle = '#000000';
	ctx.fillRect(0, 0, cw, ch);

	const cue = getSubtitleCue(elapsedSec);
	if (!cue.active) return;

	const cssW = cw / dpr;
	const cssH = ch / dpr;
	const fontPx = Math.max(18, Math.min(48, Math.round(cssW * 0.032)));
	const lineHeight = Math.round(fontPx * 1.32);
	const bottomMargin = Math.max(120, Math.round(cssH * 0.15));

	ctx.save();
	ctx.font = `700 ${Math.round(fontPx * dpr)}px "Atkinson", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'alphabetic';
	ctx.fillStyle = '#ffffff';

	const maxTextW = cw * 0.86;
	const totalLines = cue.lines.length;
	const baseY = ch - Math.round(bottomMargin * dpr) - (totalLines - 1) * Math.round(lineHeight * dpr);

	for (let i = 0; i < totalLines; i++) {
		ctx.fillText(cue.lines[i], cw * 0.5, baseY + i * Math.round(lineHeight * dpr), maxTextW);
	}
	ctx.restore();
}

export function drawZoneSweepFrame(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number,
	elapsedSec: number
): void {
	ctx.fillStyle = '#000000';
	ctx.fillRect(0, 0, cw, ch);

	const sweep = computeZoneSweepState(elapsedSec);
	const thickness = Math.max(3, Math.round(4 * dpr));
	ctx.fillStyle = '#ffffff';

	if (sweep.axis === 'vertical') {
		const x = Math.round(sweep.progress * (cw + thickness) - thickness);
		ctx.fillRect(x, 0, thickness, ch);
	} else {
		const y = Math.round(sweep.progress * (ch + thickness) - thickness);
		ctx.fillRect(0, y, cw, thickness);
	}
}

export function drawAblStepFrame(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number,
	elapsedSec: number
): void {
	ctx.fillStyle = '#000000';
	ctx.fillRect(0, 0, cw, ch);

	const step = getAblStep(elapsedSec);
	const rect = computeAblRect(cw, ch, step.fraction);
	const rx = Math.round(rect.x);
	const ry = Math.round(rect.y);
	const rw = Math.round(rect.w);
	const rh = Math.round(rect.h);

	ctx.fillStyle = '#ffffff';
	ctx.fillRect(rx, ry, rw, rh);

	// Keep label & step progress strictly inside the white patch so dark surround stays pure 0 nit.
	const fontPx = Math.max(Math.round(11 * dpr), Math.min(Math.round(26 * dpr), Math.round(Math.min(rw, rh) * 0.14)));
	ctx.save();
	ctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
	ctx.fillText(step.label, rx + rw * 0.5, ry + rh * 0.5);

	const barH = Math.max(2, Math.round(3 * dpr));
	const barW = Math.max(12, Math.round(rw * 0.5));
	const barX = rx + Math.round((rw - barW) * 0.5);
	const barY = Math.min(ry + rh - barH - Math.round(6 * dpr), ry + Math.round(rh * 0.5 + fontPx * 0.95));
	if (barY > ry + 2 && barW < rw - 8) {
		ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
		ctx.fillRect(barX, barY, barW, barH);
		ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
		ctx.fillRect(barX, barY, Math.round(barW * step.progress), barH);
	}
	ctx.restore();
}

export function drawGradientsPattern(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number
): void {
	const w = Math.max(1, Math.round(cw));
	const h = Math.max(1, Math.round(ch));
	const img = ctx.createImageData(w, h);
	const data = img.data;

	const bands: ReadonlyArray<{
		heightFrac: number;
		label: string;
		rgb: (t: number) => [number, number, number];
	}> = [
		{
			heightFrac: 0.28,
			label: 'GRAY 0–255',
			rgb: (t) => {
				const v = Math.round(t * 255);
				return [v, v, v];
			}
		},
		{
			heightFrac: 0.2,
			label: 'SHADOW 0–63 (NEAR-BLACK BANDING)',
			rgb: (t) => {
				const v = Math.round(t * 63);
				return [v, v, v];
			}
		},
		{
			heightFrac: 0.17,
			label: 'RED 0–255',
			rgb: (t) => [Math.round(t * 255), 0, 0]
		},
		{
			heightFrac: 0.17,
			label: 'GREEN 0–255',
			rgb: (t) => [0, Math.round(t * 255), 0]
		},
		{
			heightFrac: 0.18,
			label: 'BLUE 0–255',
			rgb: (t) => [0, 0, Math.round(t * 255)]
		}
	];

	const sepPx = Math.max(1, Math.round(dpr));
	const rowBounds: Array<{ start: number; end: number; label: string }> = [];
	let yCursor = 0;

	bands.forEach((band, bi) => {
		const isLast = bi === bands.length - 1;
		const end = isLast ? h : Math.min(h, yCursor + Math.round(h * band.heightFrac));
		const start = yCursor;
		rowBounds.push({ start, end, label: band.label });

		const bandRow = new Uint8ClampedArray(w * 4);
		for (let x = 0; x < w; x++) {
			const t = w > 1 ? x / (w - 1) : 0;
			const [r, g, b] = band.rgb(t);
			const off = x * 4;
			bandRow[off] = r;
			bandRow[off + 1] = g;
			bandRow[off + 2] = b;
			bandRow[off + 3] = 255;
		}

		for (let y = start; y < end; y++) {
			if (!isLast && y >= end - sepPx) {
				const rowOff = y * w * 4;
				for (let x = 0; x < w; x++) {
					data[rowOff + x * 4 + 3] = 255;
				}
			} else {
				data.set(bandRow, y * w * 4);
			}
		}
		yCursor = end;
	});

	ctx.putImageData(img, 0, 0);

	// Subtle corner labels placed in dark left side of each ramp
	ctx.save();
	const fontPx = Math.max(10, Math.round(12 * dpr));
	ctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'top';
	for (const rb of rowBounds) {
		const padX = Math.round(14 * dpr);
		const padY = Math.round(10 * dpr);
		ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
		ctx.fillText(rb.label, padX, rb.start + padY);
	}
	ctx.restore();
}

export function drawClippingStepsPattern(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number
): void {
	const halfH = Math.floor(ch * 0.5);
	const cssW = cw / dpr;
	const cols = cssW < 760 ? 7 : 21;
	const rows = Math.ceil(21 / cols);

	// Top half: black levels 0..20
	ctx.fillStyle = '#000000';
	ctx.fillRect(0, 0, cw, halfH);

	// Bottom half: white levels 235..255
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, halfH, cw, ch - halfH);

	const headerFont = Math.max(10, Math.round(12 * dpr));
	const labelFont = Math.max(9, Math.round((cols === 7 ? 11 : 10) * dpr));
	const padX = Math.round(Math.max(12, cssW * 0.03) * dpr);
	const topHeadPad = Math.round(16 * dpr);
	const gapX = Math.round(4 * dpr);
	const gapY = Math.round(8 * dpr);
	const gridW = cw - padX * 2;
	const gridH = Math.max(40, halfH - topHeadPad - headerFont - Math.round(28 * dpr));
	const cellW = Math.floor((gridW - gapX * (cols - 1)) / cols);
	const cellH = Math.floor((gridH - gapY * (rows - 1)) / rows);
	const totalGridW = cellW * cols + gapX * (cols - 1);
	const startX = Math.round((cw - totalGridW) * 0.5);
	const patchLabelH = Math.round(labelFont * 1.45);
	const boxH = Math.max(12, cellH - patchLabelH);

	ctx.save();
	ctx.textAlign = 'center';

	// Section headings
	ctx.font = `700 ${headerFont}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
	ctx.textBaseline = 'top';
	ctx.fillStyle = '#787878';
	ctx.fillText('BLACK LEVELS 0–20  ·  DISTINGUISH 1–4 FOR FULL RANGE  ·  *16 = LIMITED FLOOR', cw * 0.5, topHeadPad, cw - padX * 2);

	ctx.fillStyle = '#6b7280';
	ctx.fillText('WHITE LEVELS 235–255  ·  DISTINGUISH 251–254 FOR FULL RANGE  ·  *235 = LIMITED CEILING', cw * 0.5, halfH + topHeadPad, cw - padX * 2);

	// Swatch helper
	const drawSide = (levels: readonly number[], offsetY: number, isWhiteSide: boolean, highlightLevel: number) => {
		const yBase = offsetY + topHeadPad + headerFont + Math.round(14 * dpr);
		ctx.font = `700 ${labelFont}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
		ctx.textBaseline = 'top';

		levels.forEach((level, idx) => {
			const r = Math.floor(idx / cols);
			const c = idx % cols;
			const x = startX + c * (cellW + gapX);
			const y = yBase + r * (cellH + gapY);

			ctx.fillStyle = `rgb(${level}, ${level}, ${level})`;
			ctx.fillRect(x, y, cellW, boxH);

			// Very subtle outline so 0 on black / 255 on white still shows swatch footprint
			if (level === 0 || level === 255 || level === highlightLevel) {
				ctx.strokeStyle = level === highlightLevel
					? '#ea580c'
					: (isWhiteSide ? 'rgba(0, 0, 0, 0.14)' : 'rgba(255, 255, 255, 0.14)');
				ctx.lineWidth = Math.max(1, Math.round(dpr));
				ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, boxH - 1);
			}

			ctx.fillStyle = level === highlightLevel
				? '#ea580c'
				: (isWhiteSide ? '#6b7280' : '#787878');
			const tag = level === highlightLevel ? `${level}*` : String(level);
			ctx.fillText(tag, x + cellW * 0.5, y + boxH + Math.round(4 * dpr), cellW);
		});
	};

	drawSide(CLIPPING_BLACK_LEVELS, 0, false, 16);
	drawSide(CLIPPING_WHITE_LEVELS, halfH, true, 235);

	ctx.restore();
}

export function drawChroma444Pattern(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number
): void {
	if (cw < 1 || ch < 1) return;
	ctx.fillStyle = '#000000';
	ctx.fillRect(0, 0, cw, ch);
	ctx.imageSmoothingEnabled = false;

	const isPortrait = ch > cw;
	const cols = isPortrait ? 2 : 3;
	const rows = isPortrait ? 3 : 2;
	const tileW = Math.floor(cw / cols);
	const tileH = Math.floor(ch / rows);

	const chromaPairs: ReadonlyArray<{ title: string; fg: string; bg: string }> = [
		{ title: 'R / B 4:4:4', fg: '#ff0000', bg: '#0000ff' },
		{ title: 'B / R 4:4:4', fg: '#0000ff', bg: '#ff0000' },
		{ title: 'M / C 4:4:4', fg: '#ff00ff', bg: '#00ffff' },
		{ title: 'G / M 4:4:4', fg: '#00ff00', bg: '#ff00ff' }
	];

	const drawTileHeader = (x: number, y: number, w: number, text: string, lightBg = false) => {
		const fontPx = Math.max(10, Math.round(11 * dpr));
		const pad = Math.round(8 * dpr);
		ctx.save();
		ctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
		const tw = Math.ceil(ctx.measureText(text).width) + pad * 2;
		const th = fontPx + Math.round(10 * dpr);
		ctx.fillStyle = lightBg ? 'rgba(255, 255, 255, 0.88)' : 'rgba(0, 0, 0, 0.84)';
		ctx.fillRect(x + Math.round(8 * dpr), y + Math.round(8 * dpr), Math.min(w - 16, tw), th);
		ctx.fillStyle = lightBg ? '#000000' : '#ffffff';
		ctx.textAlign = 'left';
		ctx.textBaseline = 'middle';
		ctx.fillText(text, x + Math.round(8 * dpr) + pad, y + Math.round(8 * dpr) + th * 0.5);
		ctx.restore();
	};

	// First 4 tiles: chroma subsampling 1px/2px stripes + 1px bitmap font
	chromaPairs.forEach((pair, idx) => {
		const col = idx % cols;
		const row = Math.floor(idx / cols);
		const tx = col * tileW;
		const ty = row * tileH;
		const tw = col === cols - 1 ? cw - tx : tileW;
		const th = row === rows - 1 ? ch - ty : tileH;

		ctx.fillStyle = pair.bg;
		ctx.fillRect(tx, ty, tw, th);

		// Top half: native 1-physical-pixel alternating vertical stripes
		const stripeH = Math.floor(th * 0.44);
		ctx.fillStyle = pair.fg;
		for (let x = tx; x < tx + tw; x += 2) {
			ctx.fillRect(x, ty, 1, stripeH);
		}

		// Middle: 2-physical-pixel alternating vertical stripes
		const midY = ty + stripeH + Math.round(2 * dpr);
		const midH = Math.floor(th * 0.18);
		ctx.fillStyle = pair.bg;
		ctx.fillRect(tx, midY, tw, midH);
		ctx.fillStyle = pair.fg;
		for (let x = tx; x < tx + tw; x += 4) {
			ctx.fillRect(x, midY, 2, midH);
		}

		// Bottom: native 1x & 2x crisp bitmap "4:4:4 CHROMA" text
		const textZoneY = midY + midH;
		const textStr = '4:4:4 CHROMA';
		const scale1 = 1;
		const scale2 = Math.max(2, Math.round(dpr));
		const textW1 = textStr.length * 6 * scale1;
		const textW2 = textStr.length * 6 * scale2;
		const availH = ty + th - textZoneY;
		drawBitmapText(ctx, textStr, tx + (tw - textW1) * 0.5, textZoneY + availH * 0.25 - 3, scale1, pair.fg);
		if (textW2 < tw - 16) {
			drawBitmapText(ctx, textStr, tx + (tw - textW2) * 0.5, textZoneY + availH * 0.62 - 3 * scale2, scale2, pair.fg);
		}

		drawTileHeader(tx, ty, tw, pair.title);
	});

	// Tile 5: native 1:1 sharpness lines (1px vertical & 1px horizontal)
	{
		const idx = 4;
		const col = idx % cols;
		const row = Math.floor(idx / cols);
		const tx = col * tileW;
		const ty = row * tileH;
		const tw = col === cols - 1 ? cw - tx : tileW;
		const th = row === rows - 1 ? ch - ty : tileH;

		const halfH = Math.floor(th * 0.5);
		ctx.fillStyle = '#000000';
		ctx.fillRect(tx, ty, tw, th);
		ctx.fillStyle = '#ffffff';
		for (let x = tx; x < tx + tw; x += 2) {
			ctx.fillRect(x, ty, 1, halfH);
		}
		for (let y = ty + halfH; y < ty + th; y += 2) {
			ctx.fillRect(tx, y, tw, 1);
		}
		drawTileHeader(tx, ty, tw, '1:1 1PX V / H');
	}

	// Tile 6: native 1x1 & 2x2 black/white checkerboard mapping check
	{
		const idx = 5;
		const col = idx % cols;
		const row = Math.floor(idx / cols);
		const tx = col * tileW;
		const ty = row * tileH;
		const tw = col === cols - 1 ? cw - tx : tileW;
		const th = row === rows - 1 ? ch - ty : tileH;

		const halfH = Math.floor(th * 0.5);
		if (tw > 0 && th > 0) {
			const img = ctx.createImageData(tw, th);
			const data = img.data;
			for (let y = 0; y < th; y++) {
				const rowOff = y * tw * 4;
				const isTop = y < halfH;
				for (let x = 0; x < tw; x++) {
					const on = isTop ? (((x + y) & 1) === 0) : ((((x >> 1) + ((y - halfH) >> 1)) & 1) === 0);
					const v = on ? 255 : 0;
					const off = rowOff + x * 4;
					data[off] = v;
					data[off + 1] = v;
					data[off + 2] = v;
					data[off + 3] = 255;
				}
			}
			ctx.putImageData(img, tx, ty);
		}
		drawTileHeader(tx, ty, tw, '1:1 1PX / 2PX GRID');
	}

	// Crisp tile separator hairlines
	ctx.fillStyle = '#52525b';
	for (let c = 1; c < cols; c++) {
		ctx.fillRect(c * tileW, 0, Math.max(1, Math.round(dpr)), ch);
	}
	for (let r = 1; r < rows; r++) {
		ctx.fillRect(0, r * tileH, cw, Math.max(1, Math.round(dpr)));
	}
}

export function drawSubpixelFringingPattern(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number
): void {
	const halfH = Math.floor(ch * 0.5);
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, 0, cw, halfH);
	ctx.fillStyle = '#000000';
	ctx.fillRect(0, halfH, cw, ch - halfH);

	const sample = 'The quick brown fox jumps over 0123456789  |||  ===  HHH  III';
	const sizes = [10, 12, 14, 18, 24, 34];

	const drawHalf = (offsetY: number, bandH: number, fg: string, bg: string, heading: string) => {
		const padX = Math.round(Math.max(16, (cw / dpr) * 0.04) * dpr);
		let y = offsetY + Math.round(18 * dpr);

		ctx.save();
		ctx.fillStyle = fg;
		ctx.textAlign = 'left';
		ctx.textBaseline = 'top';

		ctx.font = `700 ${Math.round(11 * dpr)}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
		ctx.globalAlpha = 0.65;
		ctx.fillText(heading, padX, y, cw - padX * 2);
		ctx.globalAlpha = 1;
		y += Math.round(22 * dpr);

		const textZoneEnd = offsetY + Math.floor(bandH * 0.72);
		for (const sz of sizes) {
			const scaled = Math.round(sz * dpr);
			if (y + scaled > textZoneEnd) break;
			ctx.font = `500 ${scaled}px "Atkinson", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
			ctx.fillText(sample, padX, y, cw - padX * 2);
			y += Math.round(scaled * 1.42);
		}

		// Bottom strip: hairline 1px/2px/3px bars + diagonal ramps (exposes triangular QD-OLED fringing)
		const stripY = offsetY + Math.floor(bandH * 0.76);
		const stripH = Math.max(24, offsetY + bandH - stripY - Math.round(16 * dpr));
		const sectionW = Math.floor((cw - padX * 2) / 3);

		// 1px vertical bars
		ctx.fillStyle = fg;
		for (let x = padX; x < padX + sectionW - 8; x += 2) {
			ctx.fillRect(x, stripY, 1, stripH);
		}

		// 2px vertical bars + 1px horizontal bars
		const s2x = padX + sectionW;
		const halfStripH = Math.floor(stripH * 0.5);
		for (let x = s2x; x < s2x + sectionW - 8; x += 4) {
			ctx.fillRect(x, stripY, 2, halfStripH - 2);
		}
		for (let ry = stripY + halfStripH + 2; ry < stripY + stripH; ry += 2) {
			ctx.fillRect(s2x, ry, sectionW - 8, 1);
		}

		// High-contrast diagonal edge box (green/magenta edge fringing hotspot on QD-OLED)
		const s3x = padX + sectionW * 2;
		const s3w = Math.max(24, cw - padX - s3x);
		ctx.fillStyle = bg;
		ctx.fillRect(s3x, stripY, s3w, stripH);
		ctx.strokeStyle = fg;
		ctx.lineWidth = Math.max(1, Math.round(dpr));
		ctx.beginPath();
		ctx.moveTo(s3x, stripY + stripH);
		ctx.lineTo(s3x + s3w, stripY);
		ctx.moveTo(s3x, stripY);
		ctx.lineTo(s3x + s3w, stripY + stripH);
		ctx.moveTo(s3x, stripY + stripH * 0.5);
		ctx.lineTo(s3x + s3w, stripY + stripH * 0.5);
		ctx.stroke();

		ctx.restore();
	};

	drawHalf(0, halfH, '#000000', '#ffffff', 'BLACK ON WHITE  ·  INSPECT VERTICAL & DIAGONAL EDGES FOR RGB/BGR/QD-OLED FRINGING');
	drawHalf(halfH, ch - halfH, '#ffffff', '#000000', 'WHITE ON BLACK  ·  CHECK TEXT CLARITY & COLOR HALOS');
}

export function drawPixelInversionPattern(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number
): void {
	const w = Math.max(1, Math.round(cw));
	const h = Math.max(1, Math.round(ch));
	const isPortrait = h > w;
	const cols = isPortrait ? 2 : 3;
	const rows = isPortrait ? 3 : 2;
	const tileW = Math.floor(w / cols);
	const tileH = Math.floor(h / rows);

	const img = ctx.createImageData(w, h);
	const data = img.data;

	const labels = [
		'1×1 CHECKER (B/W)',
		'1×1 CHECKER (GRAY)',
		'1PX HORIZONTAL',
		'1PX VERTICAL',
		'2×2 CHECKER',
		'2×1 PIXEL WALK'
	];

	for (let y = 0; y < h; y++) {
		const row = Math.min(rows - 1, Math.floor(y / tileH));
		const ly = y - row * tileH;
		const rowOff = y * w * 4;
		for (let x = 0; x < w; x++) {
			const col = Math.min(cols - 1, Math.floor(x / tileW));
			const lx = x - col * tileW;
			const tileIdx = row * cols + col;
			let v = 0;

			switch (tileIdx) {
				case 0: // 1x1 B/W checkerboard
					v = ((lx + ly) & 1) === 0 ? 255 : 0;
					break;
				case 1: // 1x1 dark-gray / light-gray checkerboard
					v = ((lx + ly) & 1) === 0 ? 191 : 64;
					break;
				case 2: // 1px horizontal lines
					v = (ly & 1) === 0 ? 255 : 0;
					break;
				case 3: // 1px vertical lines
					v = (lx & 1) === 0 ? 255 : 0;
					break;
				case 4: // 2x2 checkerboard
					v = (((lx >> 1) + (ly >> 1)) & 1) === 0 ? 255 : 0;
					break;
				default: // 2x1 horizontal-pair checkerboard (Lagom inversion killer)
					v = (((lx >> 1) + ly) & 1) === 0 ? 255 : 0;
					break;
			}

			const off = rowOff + x * 4;
			data[off] = v;
			data[off + 1] = v;
			data[off + 2] = v;
			data[off + 3] = 255;
		}
	}

	ctx.putImageData(img, 0, 0);

	// Crisp tile dividers and small opaque corner labels
	ctx.fillStyle = '#ea580c';
	const div = Math.max(1, Math.round(dpr));
	for (let c = 1; c < cols; c++) {
		ctx.fillRect(c * tileW, 0, div, h);
	}
	for (let r = 1; r < rows; r++) {
		ctx.fillRect(0, r * tileH, w, div);
	}

	ctx.save();
	const fontPx = Math.max(10, Math.round(11 * dpr));
	ctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'middle';
	const padX = Math.round(8 * dpr);
	const pillH = fontPx + Math.round(10 * dpr);
	labels.forEach((label, idx) => {
		const col = idx % cols;
		const row = Math.floor(idx / cols);
		const x = col * tileW + Math.round(10 * dpr);
		const y = row * tileH + Math.round(10 * dpr);
		const tw = Math.ceil(ctx.measureText(label).width) + padX * 2;
		ctx.fillStyle = 'rgba(0, 0, 0, 0.86)';
		ctx.fillRect(x, y, Math.min(tileW - 20, tw), pillH);
		ctx.fillStyle = '#ffffff';
		ctx.fillText(label, x + padX, y + pillH * 0.5);
	});
	ctx.restore();
}

export function drawGammaCheckPattern(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number
): void {
	const w = Math.max(1, Math.round(cw));
	const h = Math.max(1, Math.round(ch));
	const topPad = Math.round(44 * dpr);
	const bottomPad = Math.round(18 * dpr);
	const usableH = Math.max(80, h - topPad - bottomPad);
	const cols = 4; // Gray, Red, Green, Blue
	const rows = GAMMA_TARGETS.length; // 1.8, 2.0, 2.2, 2.4
	const colW = Math.floor(w / cols);
	const rowH = Math.floor(usableH / rows);

	const img = ctx.createImageData(w, h);
	const data = img.data;

	// Fill dark background
	for (let i = 3; i < data.length; i += 4) {
		data[i] = 255;
	}

	const channels: ReadonlyArray<[number, number, number]> = [
		[1, 1, 1], // Gray
		[1, 0, 0], // Red
		[0, 1, 0], // Green
		[0, 0, 1]  // Blue
	];
	const channelNames = ['GRAY', 'RED', 'GREEN', 'BLUE'];

	const gapX = Math.max(2, Math.round(8 * dpr));
	const gapY = Math.max(2, Math.round(6 * dpr));

	for (let r = 0; r < rows; r++) {
		const targetGamma = GAMMA_TARGETS[r];
		const matchVal = gammaMatchByte(targetGamma, 0.5);
		const y0 = topPad + r * rowH + gapY;
		const y1 = topPad + (r + 1) * rowH - gapY;
		const boxH = y1 - y0;
		const innerY0 = y0 + Math.floor(boxH * 0.24);
		const innerY1 = y1 - Math.floor(boxH * 0.24);

		for (let c = 0; c < cols; c++) {
			const [mr, mg, mb] = channels[c];
			const x0 = c * colW + gapX;
			const x1 = (c + 1) * colW - gapX;
			const boxW = x1 - x0;
			const innerX0 = x0 + Math.floor(boxW * 0.28);
			const innerX1 = x1 - Math.floor(boxW * 0.28);

			for (let y = y0; y < y1; y++) {
				const isStripeBright = (y & 1) === 0;
				const ditherVal = isStripeBright ? 255 : 0;
				const inInnerY = y >= innerY0 && y < innerY1;
				const rowOff = y * w * 4;
				for (let x = x0; x < x1; x++) {
					const val = (inInnerY && x >= innerX0 && x < innerX1) ? matchVal : ditherVal;
					const off = rowOff + x * 4;
					data[off] = val * mr;
					data[off + 1] = val * mg;
					data[off + 2] = val * mb;
					data[off + 3] = 255;
				}
			}
		}
	}

	ctx.putImageData(img, 0, 0);

	// Header & row labels
	ctx.save();
	const headFont = Math.max(10, Math.round(12 * dpr));
	ctx.font = `700 ${headFont}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillStyle = '#d4d4d8';
	ctx.fillText('GAMMA & VIEWING ANGLE CHECK  ·  STEP BACK SLIGHTLY: MATCHING PATCH BLENDS INTO 1PX STRIPES', w * 0.5, Math.round(16 * dpr), w - 24);

	const colFont = Math.max(9, Math.round(10 * dpr));
	ctx.font = `700 ${colFont}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
	for (let c = 0; c < cols; c++) {
		ctx.fillStyle = c === 0 ? '#a1a1aa' : (c === 1 ? '#f87171' : (c === 2 ? '#4ade80' : '#60a5fa'));
		ctx.fillText(channelNames[c], c * colW + colW * 0.5, Math.round(34 * dpr));
	}

	for (let r = 0; r < rows; r++) {
		const targetGamma = GAMMA_TARGETS[r];
		const label = `γ ${targetGamma.toFixed(1)}`;
		const cy = topPad + r * rowH + rowH * 0.5;
		const pillW = Math.round(52 * dpr);
		const pillH = Math.round(20 * dpr);
		for (let c = 0; c < cols; c++) {
			const cx = c * colW + colW * 0.5;
			ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
			ctx.fillRect(cx - pillW * 0.5, cy - pillH * 0.5, pillW, pillH);
			ctx.fillStyle = targetGamma === 2.2 ? '#fb923c' : '#ffffff';
			ctx.fillText(label, cx, cy);
		}
	}
	ctx.restore();
}

export function drawGeometryFramePattern(
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number
): void {
	const w = Math.max(1, Math.round(cw));
	const h = Math.max(1, Math.round(ch));

	ctx.fillStyle = '#000000';
	ctx.fillRect(0, 0, w, h);

	// Subtle square alignment grid (64 CSS px)
	const gridStep = Math.max(24, Math.round(64 * dpr));
	ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
	ctx.lineWidth = 1;
	ctx.beginPath();
	const cx = Math.round(w * 0.5);
	const cy = Math.round(h * 0.5);
	for (let x = cx; x < w; x += gridStep) {
		ctx.moveTo(x + 0.5, 0);
		ctx.lineTo(x + 0.5, h);
	}
	for (let x = cx - gridStep; x >= 0; x -= gridStep) {
		ctx.moveTo(x + 0.5, 0);
		ctx.lineTo(x + 0.5, h);
	}
	for (let y = cy; y < h; y += gridStep) {
		ctx.moveTo(0, y + 0.5);
		ctx.lineTo(w, y + 0.5);
	}
	for (let y = cy - gridStep; y >= 0; y -= gridStep) {
		ctx.moveTo(0, y + 0.5);
		ctx.lineTo(w, y + 0.5);
	}
	ctx.stroke();

	// Diagonals corner to corner
	ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
	ctx.lineWidth = Math.max(1, Math.round(dpr));
	ctx.beginPath();
	ctx.moveTo(0, 0);
	ctx.lineTo(w, h);
	ctx.moveTo(w, 0);
	ctx.lineTo(0, h);
	ctx.stroke();

	// Center crosshair
	ctx.strokeStyle = 'rgba(251, 146, 60, 0.85)';
	ctx.lineWidth = Math.max(1, Math.round(dpr));
	ctx.beginPath();
	ctx.moveTo(cx + 0.5, 0);
	ctx.lineTo(cx + 0.5, h);
	ctx.moveTo(0, cy + 0.5);
	ctx.lineTo(w, cy + 0.5);
	ctx.stroke();

	// Concentric aspect-ratio circles (must look perfectly round)
	const maxR = Math.min(w, h) * 0.44;
	ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
	ctx.lineWidth = Math.max(1, Math.round(1.5 * dpr));
	for (const frac of [0.22, 0.52, 0.85, 1.0]) {
		ctx.beginPath();
		ctx.arc(cx, cy, maxR * frac, 0, Math.PI * 2);
		ctx.stroke();
	}

	// Secondary orange inset frame (24 CSS px safety margin)
	const inset = Math.round(24 * dpr);
	ctx.strokeStyle = '#ea580c';
	ctx.lineWidth = Math.max(1, Math.round(dpr));
	ctx.strokeRect(inset + 0.5, inset + 0.5, w - inset * 2 - 1, h - inset * 2 - 1);

	// Exact outer 1-physical-pixel perimeter frame (overscan / bezel crop check)
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, 0, w, 1);
	ctx.fillRect(0, h - 1, w, 1);
	ctx.fillRect(0, 0, 1, h);
	ctx.fillRect(w - 1, 0, 1, h);

	// Corner labels
	ctx.save();
	const cornerFont = Math.max(10, Math.round(11 * dpr));
	ctx.font = `700 ${cornerFont}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
	ctx.fillStyle = '#fb923c';
	const cPad = inset + Math.round(8 * dpr);
	ctx.textBaseline = 'top';
	ctx.textAlign = 'left';
	ctx.fillText('TL 1PX', cPad, cPad);
	ctx.textAlign = 'right';
	ctx.fillText('TR 1PX', w - cPad, cPad);
	ctx.textBaseline = 'bottom';
	ctx.textAlign = 'left';
	ctx.fillText('BL 1PX', cPad, h - cPad);
	ctx.textAlign = 'right';
	ctx.fillText('BR 1PX', w - cPad, h - cPad);

	// Center readout pill with live CSS, DPR & physical pixel dimensions
	const cssW = Math.round(w / dpr);
	const cssH = Math.round(h / dpr);
	const readout = `CSS ${cssW}×${cssH}  ·  DPR ${dpr.toFixed(2)}  ·  BACKING ${w}×${h} PX`;
	const pillFont = Math.max(10, Math.round(12 * dpr));
	ctx.font = `700 ${pillFont}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
	const tw = Math.ceil(ctx.measureText(readout).width) + Math.round(24 * dpr);
	const th = pillFont + Math.round(16 * dpr);
	ctx.fillStyle = 'rgba(0, 0, 0, 0.9)';
	ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
	ctx.lineWidth = Math.max(1, Math.round(dpr));
	const px = Math.round(cx - tw * 0.5);
	const py = Math.round(cy - th * 0.5);
	ctx.fillRect(px, py, tw, th);
	ctx.strokeRect(px + 0.5, py + 0.5, tw - 1, th - 1);
	ctx.fillStyle = '#ffffff';
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText(readout, cx, cy, w - 32);
	ctx.restore();
}

export function drawStaticPanelPattern(
	pattern: PanelTestPattern,
	ctx: CanvasRenderingContext2D,
	cw: number,
	ch: number,
	dpr: number
): void {
	switch (pattern) {
		case 'gradients':
			drawGradientsPattern(ctx, cw, ch, dpr);
			break;
		case 'clipping-steps':
			drawClippingStepsPattern(ctx, cw, ch, dpr);
			break;
		case 'chroma-444':
			drawChroma444Pattern(ctx, cw, ch, dpr);
			break;
		case 'subpixel-fringing':
			drawSubpixelFringingPattern(ctx, cw, ch, dpr);
			break;
		case 'pixel-inversion':
			drawPixelInversionPattern(ctx, cw, ch, dpr);
			break;
		case 'gamma-check':
			drawGammaCheckPattern(ctx, cw, ch, dpr);
			break;
		case 'geometry-frame':
			drawGeometryFramePattern(ctx, cw, ch, dpr);
			break;
		default:
			break;
	}
}
