import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyCodecBadge, type CodecCap } from './codecStudio';

function makeCap(overrides: Partial<CodecCap>): CodecCap {
	return {
		encSupported: false,
		encHw: 'na',
		encSw: false,
		decSupported: false,
		decHw: 'na',
		decSw: false,
		...overrides,
	};
}

describe('codecStudio resource cleanup, mobile downscale & source ordering invariants', () => {
	const root = process.cwd();
	const codecSrc = fs.readFileSync(path.join(root, 'src/lib/codecStudio.ts'), 'utf8');
	const spotlightSrc = fs.readFileSync(path.join(root, 'src/components/CodecSpotlight.astro'), 'utf8');
	const threeCadSrc = fs.readFileSync(path.join(root, 'src/lib/threeCad.ts'), 'utf8');

	it('downscales 4K clips to 1080p on mobile/tablet in both probe and encode paths', () => {
		const maxWMatches = codecSrc.match(/const maxW = isMobileDevice \? 1920 : 3840;/g) ?? [];
		const maxHMatches = codecSrc.match(/const maxH = isMobileDevice \? 1080 : 2160;/g) ?? [];
		expect(maxWMatches.length).toBeGreaterThanOrEqual(2);
		expect(maxHMatches.length).toBeGreaterThanOrEqual(2);
		expect(codecSrc).toContain('isMobileDevice ? { width: 1920, height: 1080 } : { width: 3840, height: 2160 }');
	});

	it('closes every VideoFrame in finally blocks, releases superseded ImageBitmaps, and revokes Object URLs', () => {
		const newFrameCount = (codecSrc.match(/new VideoFrame\(/g) ?? []).length;
		expect(newFrameCount).toBeGreaterThanOrEqual(2);
		const finallyFrameCloseCount = (
			codecSrc.match(/(?:finally\s*\{|\.finally\s*\(\(\)\s*=>\s*\{)\s*(?:try\s*\{\s*)?(?:videoFrame|frame)\.close\(\)/g) ?? []
		).length;
		expect(finallyFrameCloseCount).toBeGreaterThanOrEqual(4);

		expect(codecSrc).toContain('localDecoded[fIdx]?.close();');
		expect(codecSrc).toContain('closeBitmaps(sourceBitmaps);');
		expect(codecSrc).toContain('closeBitmaps(decodedBitmaps);');
		expect(codecSrc).toContain('closeActiveCodecs();');
		expect(codecSrc).toContain("window.addEventListener('pagehide'");

		const revokeCount = (codecSrc.match(/URL\.revokeObjectURL\(/g) ?? []).length;
		expect(revokeCount).toBeGreaterThanOrEqual(4);
	});

	it('keeps MP4 (H.264) before WebM (VP9) if multiple <source> elements exist in CodecSpotlight.astro', () => {
		const sources = [...spotlightSrc.matchAll(/<source\s+[^>]*type="([^"]+)"[^>]*>/g)].map((m) => m[1]);
		expect(sources.length).toBeGreaterThanOrEqual(1);
		const mp4Idx = sources.findIndex((t) => t.includes('video/mp4'));
		const webmIdx = sources.findIndex((t) => t.includes('video/webm'));
		expect(mp4Idx).toBeGreaterThanOrEqual(0);
		if (webmIdx !== -1) {
			expect(mp4Idx).toBeLessThan(webmIdx);
		}
	});

	it('covers remaining classifyCodecBadge branches for HW-only encode without SW decode and unk+na decode', () => {
		const encOnlyNoSw = classifyCodecBadge(makeCap({ encSupported: true, encHw: 'hw', decSupported: false, decHw: 'na', decSw: false }));
		expect(encOnlyNoSw.kind).toBe('hw-enc-na');
		expect(encOnlyNoSw.description).toContain('Decode unsupported');

		const decUnkOnly = classifyCodecBadge(makeCap({ decSupported: true, decHw: 'unk', encHw: 'na' }));
		expect(decUnkOnly.kind).toBe('unk');
		expect(decUnkOnly.unsupported).toBe(false);
	});

	it('keeps threeCad.ts as an explicit tree-shakeable subset without wildcard re-exports', () => {
		expect(threeCadSrc).not.toContain('export *');
		expect(threeCadSrc).not.toContain('OrbitControls');
		expect(threeCadSrc).not.toContain('RoomEnvironment');
		expect(threeCadSrc).toContain('WebGLRenderer');
		expect(threeCadSrc).toContain('BufferGeometry');
	});
});
