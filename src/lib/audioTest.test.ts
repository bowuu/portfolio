import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('AudioTest.astro invariants & continuous spectrogram accumulation', () => {
	const src = fs.readFileSync(path.join(process.cwd(), 'src/components/AudioTest.astro'), 'utf8');

	it('remains silent on initial load with 50% default volume and hard-knee -3 dBFS limiter', () => {
		expect(src).toMatch(/id="audio-volume-slider"[^>]*value="0\.5"/);
		expect(src).toContain('aria-label="50% volume, set to 100%">50%</button>');
		expect(src).toContain('compressor.threshold.setValueAtTime(-3, audioCtx.currentTime);');
		expect(src).toContain('compressor.knee.setValueAtTime(0, audioCtx.currentTime);');
		expect(src).toContain('compressor.ratio.setValueAtTime(20, audioCtx.currentTime);');
		expect(src).toContain('// Lazy initialize AudioContext on user interaction');
		// setupAudioTest must not eagerly instantiate AudioContext
		expect(src).not.toMatch(/function setupAudioTest[\s\S]{0,600}getAudioContext\(\)/);
	});

	it('continuously accumulates spectrogram history whenever active across Spectrum, Waveform, and Spectrogram', () => {
		const loopStart = src.indexOf('function renderActiveVisualizer(');
		const loopEnd = src.indexOf('function resizeCanvases(', loopStart);
		expect(loopStart).toBeGreaterThan(-1);
		expect(loopEnd).toBeGreaterThan(loopStart);
		const loopBody = src.slice(loopStart, loopEnd);

		expect(loopBody).toContain(
			"const isProducingSound = activeMode !== 'none' || isSweeping || (currentSourceMode !== 'sim' && !!micStream);"
		);
		expect(loopBody).toContain('if (audioCtx && (isProducingSound || spectrumDecayFactor > 0)) {');
		expect(loopBody).toContain('updateSpectrogramBuffer();');
		expect(loopBody).not.toMatch(/if\s*\(\s*activeHeroMode\s*===\s*'spectrogram'[^)]*\)\s*\{\s*updateSpectrogramBuffer\(\)/);
		expect(loopBody).toContain('lastSpecTime = 0;');
	});

	it('guards idle spectrogram buffer allocation, preserves history across resize, and matches theme silence floors', () => {
		const fnStart = src.indexOf('function updateSpectrogramBuffer()');
		const fnEnd = src.indexOf('function renderSpectrogramScope()', fnStart);
		const fnBody = src.slice(fnStart, fnEnd);

		// Early return before creating offscreen canvas when idle
		expect(fnBody.indexOf('if (!shouldRecordWaterfall)')).toBeLessThan(
			fnBody.indexOf("document.createElement('canvas')")
		);
		// Preserves previous buffer contents across resize
		expect(fnBody).toContain('const prevCanvas = specHistoryCanvas;');
		expect(fnBody).toContain('if (prevCanvas && prevCanvas.width > 0 && prevCanvas.height > 0)');
		expect(fnBody).toContain('prevCanvas,');
		// Exact silence floor colors (#090a0d Obsidian Dark, #d9dee5 Daylight Neutral)
		expect(fnBody).toContain("isDark ? '#090a0d' : '#d9dee5'");
		expect(src).toContain('let r = isDark ? 9 : 217;');
		expect(src).toContain('let g = isDark ? 10 : 222;');
		expect(src).toContain('let b = isDark ? 13 : 229;');
		expect(src).toContain("specHistoryCtx.fillStyle = isDarkTheme ? '#090a0d' : '#d9dee5';");

		// renderSpectrogramScope scales buffer cleanly across full plot rect
		const renderSpecStart = fnEnd;
		const renderSpecEnd = src.indexOf('function renderStereoMeter(', renderSpecStart);
		const renderSpecBody = src.slice(renderSpecStart, renderSpecEnd);
		expect(renderSpecBody).toContain('specHistoryCanvas.width, specHistoryCanvas.height');
		expect(renderSpecBody).toContain('0, 0, w, Math.max(1, bottomY)');
	});

	it('halts offscreen rAF via IntersectionObserver and tears down cleanly on navigation', () => {
		expect(src).toContain('obs = new IntersectionObserver(');
		expect(src).toContain('stopHiddenRenderLoop();');
		expect(src).toContain("document.addEventListener('astro:before-swap'");
		expect(src).toContain('closeAudioEngine();');
		expect(src).toContain('disconnectObservers();');
	});
});
