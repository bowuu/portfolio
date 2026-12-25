// Shared pure helpers for privacy-preserving visitor counter hashing & bot filtering

export const BOT_UA_REGEX =
	/\b(?:bot|spider|crawl|slurp|curl|wget|python|httpclient|postman|go-http|facebookexternalhit|bytespider|gptbot|claudebot|headless|lighthouse|inspect|playwright|puppeteer|undici|axios|deno|bun)\b|gptbot|claudebot|bytespider|facebookexternalhit/i;

export interface CloudflareBotInfo {
	botManagement?: {
		verifiedBot?: boolean;
		score?: number;
	};
}

export function isLikelyBot(request: Request, cf?: CloudflareBotInfo): boolean {
	const userAgent = request.headers.get('user-agent') || '';
	if (!userAgent || BOT_UA_REGEX.test(userAgent)) {
		return true;
	}
	if (cf?.botManagement?.verifiedBot === true) {
		return true;
	}
	if (typeof cf?.botManagement?.score === 'number' && cf.botManagement.score < 30) {
		return true;
	}
	return false;
}

/**
 * Normalizes a client IP in volatile memory before hashing:
 * - IPv4 addresses are kept as-is (including all ::ffff: mapped forms, dotted or hex).
 * - IPv6 addresses are truncated to their /64 network prefix.
 */
export function normalizeIpForHash(rawIp: string): string {
	const ip = rawIp.trim().split('%')[0].toLowerCase();
	if (!ip.includes(':')) {
		return ip;
	}

	let working = ip;
	const lastColon = working.lastIndexOf(':');
	if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
		const rawIpv4Parts = working.slice(lastColon + 1).split('.');
		if (rawIpv4Parts.length !== 4 || !rawIpv4Parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) {
			return ip;
		}
		const ipv4Parts = rawIpv4Parts.map((p) => Number(p));
		const hi = ((ipv4Parts[0] << 8) | ipv4Parts[1]).toString(16);
		const lo = ((ipv4Parts[2] << 8) | ipv4Parts[3]).toString(16);
		working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
	}

	const parts = working.split('::');
	if (parts.length > 2) return ip;

	const left = parts[0] ? parts[0].split(':') : [];
	const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
	if (left.some((g) => !/^[0-9a-f]{1,4}$/.test(g)) || right.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) {
		return ip;
	}

	const missing = 8 - (left.length + right.length);
	// RFC 4291: '::' must compress at least one 16-bit group (missing >= 1)
	if (parts.length === 2 ? missing < 1 : missing !== 0) {
		return ip;
	}

	const expandedNums = [
		...left.map((h) => parseInt(h, 16)),
		...(parts.length === 2 ? new Array<number>(missing).fill(0) : []),
		...right.map((h) => parseInt(h, 16)),
	];

	if (expandedNums.length !== 8) return ip;

	// Collapse all IPv4-mapped IPv6 representations (::ffff:a.b.c.d, ::ffff:AABB:CCDD, 0:0:0:0:0:ffff:...)
	if (
		expandedNums[0] === 0 &&
		expandedNums[1] === 0 &&
		expandedNums[2] === 0 &&
		expandedNums[3] === 0 &&
		expandedNums[4] === 0 &&
		expandedNums[5] === 0xffff
	) {
		const hi = expandedNums[6];
		const lo = expandedNums[7];
		return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
	}

	const expanded = expandedNums.map((n) => n.toString(16).padStart(4, '0'));
	return `${expanded.slice(0, 4).join(':')}::/64`;
}

export async function sha256Hex(input: string): Promise<string> {
	const msgBuffer = new TextEncoder().encode(input);
	const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
	const hashArray = Array.from(new Uint8Array(hashBuffer));
	return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeEpochHash(normalizedIp: string, epoch: string, salt: string): Promise<string> {
	return sha256Hex(`${normalizedIp}::${epoch}::${salt}`);
}
