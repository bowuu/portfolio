import { describe, expect, it } from 'vitest';
import { computeEpochHash, isLikelyBot, normalizeIpForHash } from './visitorHash';

describe('visitorHash', () => {
	it('preserves IPv4 and maps all IPv4-mapped IPv6 forms consistently', () => {
		expect(normalizeIpForHash('203.0.113.42')).toBe('203.0.113.42');
		expect(normalizeIpForHash('::ffff:203.0.113.42')).toBe('203.0.113.42');
		expect(normalizeIpForHash('::ffff:cb00:712a')).toBe('203.0.113.42');
		expect(normalizeIpForHash('0:0:0:0:0:ffff:203.0.113.42')).toBe('203.0.113.42');
		expect(normalizeIpForHash('0000:0000:0000:0000:0000:ffff:cb00:712a')).toBe('203.0.113.42');
	});

	it('truncates IPv6 addresses to normalized /64 prefix, strips zone IDs, and rejects invalid :: groups', () => {
		expect(normalizeIpForHash('2001:db8:abcd:12::dead:beef')).toBe('2001:0db8:abcd:0012::/64');
		expect(normalizeIpForHash('2001:db8:abcd:12:ff00::1%eth0')).toBe('2001:0db8:abcd:0012::/64');
		expect(normalizeIpForHash('2001:db8:0:0::1')).toBe('2001:0db8:0000:0000::/64');
		expect(normalizeIpForHash('2001:db8::1')).toBe('2001:0db8:0000:0000::/64');
		expect(normalizeIpForHash('::')).toBe('0000:0000:0000:0000::/64');
		expect(normalizeIpForHash('::1')).toBe('0000:0000:0000:0000::/64');
		expect(normalizeIpForHash('1:2:3:4:5:6:7::')).toBe('0001:0002:0003:0004::/64');
		// RFC 4291: '::' must compress at least one 16-bit group
		expect(normalizeIpForHash('1:2:3:4::5:6:7:8')).toBe('1:2:3:4::5:6:7:8');
		expect(normalizeIpForHash('2001:db8::1::2')).toBe('2001:db8::1::2');
		expect(normalizeIpForHash('1:2:3:4:5:6:7:8:9')).toBe('1:2:3:4:5:6:7:8:9');
		expect(normalizeIpForHash('2001:db8::999.0.0.1')).toBe('2001:db8::999.0.0.1');
		// IPv4-translated IPv6 (not IPv4-mapped ::ffff:a.b.c.d) keeps /64 prefix
		expect(normalizeIpForHash('::ffff:0:203.0.113.42')).toBe('0000:0000:0000:0000::/64');
		// Strict dotted-quad IPv4-in-IPv6 octet syntax (reject empty, leading zeros, scientific notation, whitespace)
		expect(normalizeIpForHash('::ffff:1.2.3.')).toBe('::ffff:1.2.3.');
		expect(normalizeIpForHash('::ffff:01.2.3.4')).toBe('::ffff:01.2.3.4');
		expect(normalizeIpForHash('::ffff:1e2.0.0.1')).toBe('::ffff:1e2.0.0.1');
		expect(normalizeIpForHash('::ffff:1.2. 3.4')).toBe('::ffff:1.2. 3.4');
	});

	it('produces deterministic 64-char SHA-256 epoch hashes sensitive to epoch & salt', async () => {
		const a = await computeEpochHash('2001:0db8:abcd:0012::/64', '10', 'salt-a');
		const b = await computeEpochHash('2001:0db8:abcd:0012::/64', '10', 'salt-a');
		const diffEpoch = await computeEpochHash('2001:0db8:abcd:0012::/64', '11', 'salt-a');
		const diffSalt = await computeEpochHash('2001:0db8:abcd:0012::/64', '10', 'salt-b');

		expect(a).toMatch(/^[a-f0-9]{64}$/);
		expect(a).toBe(b);
		expect(a).not.toBe(diffEpoch);
		expect(a).not.toBe(diffSalt);
	});

	it('detects automated bots while allowing standard browsers and Cubot smartphones', () => {
		const makeReq = (ua: string) => new Request('https://brob.uk/api/visitor-counter', { headers: ua ? { 'user-agent': ua } : {} });
		expect(isLikelyBot(makeReq(''), {})).toBe(true);
		expect(isLikelyBot(makeReq('curl/8.5.0'), {})).toBe(true);
		expect(isLikelyBot(makeReq('Playwright/1.50'), {})).toBe(true);
		expect(isLikelyBot(makeReq('Mozilla/5.0 GPTBot/1.0'), {})).toBe(true);
		expect(isLikelyBot(makeReq('Mozilla/5.0 Chrome/130.0'), { botManagement: { score: 15 } })).toBe(true);
		expect(isLikelyBot(makeReq('Mozilla/5.0 Chrome/130.0'), { botManagement: { verifiedBot: true } })).toBe(true);
		expect(isLikelyBot(makeReq('Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 21) Mobile Safari/537.36'), { botManagement: { score: 90 } })).toBe(false);
		expect(isLikelyBot(makeReq('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/135.0'), { botManagement: { score: 95 } })).toBe(false);
	});
});
