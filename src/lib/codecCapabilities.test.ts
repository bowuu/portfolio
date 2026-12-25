import { describe, expect, it, vi } from 'vitest';
import {
	buildWebrtcEncoderContentTypes,
	probeMcEncoderPower,
	type MediaEncodingProbeConfig,
} from './telemetry';
import { classifyCodecBadge, type CodecCap } from './codecStudio';

const webrtcCfg: MediaEncodingProbeConfig & { type: 'webrtc' } = {
	type: 'webrtc',
	video: { contentType: 'video/H264', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 24 },
};

const recordCfgs: Array<MediaEncodingProbeConfig & { type: 'record' }> = [
	{
		type: 'record',
		video: { contentType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 24 },
	},
	{
		type: 'record',
		video: { contentType: 'video/webm; codecs="avc1.640028"', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 24 },
	},
];

describe('buildWebrtcEncoderContentTypes', () => {
	it('builds profile-matched WebRTC H.264 strings before bare video/H264', () => {
		expect(buildWebrtcEncoderContentTypes('avc', 'avc1.640028')).toEqual([
			'video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=640028',
			'video/H264; profile-level-id=640028',
			'video/H264',
		]);
		expect(buildWebrtcEncoderContentTypes('vp9')).toEqual(['video/VP9; profile-id=0', 'video/VP9']);
		expect(buildWebrtcEncoderContentTypes('hevc')).toEqual(['video/H265']);
		expect(buildWebrtcEncoderContentTypes('av1')).toEqual(['video/AV1']);
	});
});

describe('probeMcEncoderPower', () => {
	it('returns true immediately when webrtc reports supported & powerEfficient without probing record', async () => {
		const encodingInfo = vi.fn().mockResolvedValue({ supported: true, powerEfficient: true });
		await expect(probeMcEncoderPower({ encodingInfo }, [webrtcCfg], recordCfgs)).resolves.toBe(true);
		expect(encodingInfo).toHaveBeenCalledTimes(1);
		expect(encodingInfo).toHaveBeenCalledWith(webrtcCfg);
	});

	it('returns false immediately when all supported webrtc configs report powerEfficient: false (software fallback guard)', async () => {
		const encodingInfo = vi.fn().mockResolvedValue({ supported: true, powerEfficient: false });
		await expect(probeMcEncoderPower({ encodingInfo }, [webrtcCfg], recordCfgs)).resolves.toBe(false);
		expect(encodingInfo).toHaveBeenCalledTimes(1);
	});

	it('checks subsequent webrtc profile configs if an earlier one returns powerEfficient: false', async () => {
		const profileCfg: MediaEncodingProbeConfig & { type: 'webrtc' } = {
			type: 'webrtc',
			video: {
				contentType: 'video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=640028',
				width: 1920,
				height: 1080,
				bitrate: 5_000_000,
				framerate: 24,
			},
		};
		const encodingInfo = vi
			.fn()
			.mockResolvedValueOnce({ supported: true, powerEfficient: false })
			.mockResolvedValueOnce({ supported: true, powerEfficient: true });
		await expect(probeMcEncoderPower({ encodingInfo }, [webrtcCfg, profileCfg], recordCfgs)).resolves.toBe(true);
		expect(encodingInfo).toHaveBeenCalledTimes(2);
		expect(encodingInfo).toHaveBeenNthCalledWith(2, profileCfg);
	});

	it('falls back to record when webrtc returns supported: false', async () => {
		const encodingInfo = vi
			.fn()
			.mockResolvedValueOnce({ supported: false, powerEfficient: false })
			.mockResolvedValueOnce({ supported: true, powerEfficient: true });
		await expect(probeMcEncoderPower({ encodingInfo }, [webrtcCfg], recordCfgs)).resolves.toBe(true);
		expect(encodingInfo).toHaveBeenNthCalledWith(1, webrtcCfg);
		expect(encodingInfo).toHaveBeenNthCalledWith(2, recordCfgs[0]);
	});

	it('falls back to record when webrtc throws', async () => {
		const encodingInfo = vi
			.fn()
			.mockRejectedValueOnce(new TypeError('Unsupported contentType'))
			.mockResolvedValueOnce({ supported: true, powerEfficient: false })
			.mockResolvedValueOnce({ supported: false, powerEfficient: false });
		await expect(probeMcEncoderPower({ encodingInfo }, [webrtcCfg], recordCfgs)).resolves.toBe(false);
		expect(encodingInfo).toHaveBeenCalledTimes(3);
	});

	it('returns true if a subsequent record fallback reports powerEfficient: true', async () => {
		const encodingInfo = vi
			.fn()
			.mockResolvedValueOnce({ supported: false, powerEfficient: false })
			.mockResolvedValueOnce({ supported: true, powerEfficient: false })
			.mockResolvedValueOnce({ supported: true, powerEfficient: true });
		await expect(probeMcEncoderPower({ encodingInfo }, [webrtcCfg], recordCfgs)).resolves.toBe(true);
	});

	it('returns null when webrtc reports supported without boolean powerEfficient and does not fall back', async () => {
		const encodingInfo = vi.fn().mockResolvedValue({ supported: true });
		await expect(probeMcEncoderPower({ encodingInfo }, [webrtcCfg], recordCfgs)).resolves.toBeNull();
		expect(encodingInfo).toHaveBeenCalledTimes(1);
	});

	it('returns null when neither webrtc nor record succeeds', async () => {
		const encodingInfo = vi
			.fn()
			.mockRejectedValueOnce(new Error('nope'))
			.mockResolvedValueOnce({ supported: false })
			.mockRejectedValueOnce(new Error('still nope'));
		await expect(probeMcEncoderPower({ encodingInfo }, [webrtcCfg], recordCfgs)).resolves.toBeNull();
	});

	it('returns null when mediaCapabilities is missing', async () => {
		await expect(probeMcEncoderPower(undefined, [webrtcCfg], recordCfgs)).resolves.toBeNull();
	});
});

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

describe('classifyCodecBadge', () => {
	it('distinguishes HW decode with unconfirmed, software, and unsupported encode', () => {
		const decUnk = classifyCodecBadge(makeCap({ decSupported: true, decHw: 'hw', encSupported: true, encHw: 'unk' }));
		const decSw = classifyCodecBadge(makeCap({ decSupported: true, decHw: 'hw', encSupported: true, encHw: 'sw', encSw: true }));
		const decNaWithSw = classifyCodecBadge(makeCap({ decSupported: true, decHw: 'hw', encSupported: false, encHw: 'na', encSw: true }));
		const decNaOnly = classifyCodecBadge(makeCap({ decSupported: true, decHw: 'hw', encSupported: false, encHw: 'na', encSw: false }));

		expect(decUnk.kind).toBe('hw-dec-unk');
		expect(decSw.kind).toBe('hw-dec');
		expect(decNaWithSw.kind).toBe('hw-dec-na');
		expect(decNaOnly.kind).toBe('hw-dec-na');
		expect(decNaWithSw.description).toContain('software Encode available');
		expect(decNaOnly.description).toContain('Encode unsupported');
		expect(decUnk.kind).not.toBe(decNaWithSw.kind);
		expect(decUnk.kind).not.toBe(decSw.kind);
		expect(decSw.kind).not.toBe(decNaWithSw.kind);
	});

	it('distinguishes HW encode with unconfirmed, software, and unsupported decode', () => {
		expect(classifyCodecBadge(makeCap({ encSupported: true, encHw: 'hw', decSupported: true, decHw: 'unk' })).kind).toBe('hw-enc-unk');
		expect(classifyCodecBadge(makeCap({ encSupported: true, encHw: 'hw', decSupported: true, decHw: 'sw', decSw: true })).kind).toBe('hw-enc');
		const encNaWithSw = classifyCodecBadge(makeCap({ encSupported: true, encHw: 'hw', decSupported: false, decHw: 'na', decSw: true }));
		expect(encNaWithSw.kind).toBe('hw-enc-na');
		expect(encNaWithSw.description).toContain('software Decode available');
	});

	it('handles full HW, unknown HW, SW-only, and unsupported codecs', () => {
		expect(classifyCodecBadge(makeCap({ encHw: 'hw', decHw: 'hw' })).kind).toBe('hw');
		expect(classifyCodecBadge(makeCap({ encHw: 'unk', decHw: 'na' })).kind).toBe('unk');
		expect(classifyCodecBadge(makeCap({ encHw: 'sw', decHw: 'na' })).kind).toBe('sw');
		expect(classifyCodecBadge(makeCap({ encSw: true })).kind).toBe('sw');
		const na = classifyCodecBadge(makeCap({}));
		expect(na.kind).toBe('na');
		expect(na.unsupported).toBe(true);
	});
});
