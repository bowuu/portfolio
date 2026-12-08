// Shared pure helpers for privacy-preserving visitor counter hashing & bot filtering

export const BOT_UA_REGEX =
	/bot|spider|crawl|slurp|curl|wget|python|httpclient|postman|go-http|facebookexternalhit|bytespider|gptbot|claudebot|headless|lighthouse|inspect/i;

export function isLikelyBot(request: Request, cf: any): boolean {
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
 * - IPv4 addresses are kept as-is (including ::ffff: mapped forms).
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
		const ipv4Parts = working
			.slice(lastColon + 1)
			.split('.')
			.map((n) => Number(n));
		if (ipv4Parts.length === 4 && ipv4Parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
			if (working.startsWith('::ffff:')) {
				return ipv4Parts.join('.');
			}
			const hi = ((ipv4Parts[0] << 8) | ipv4Parts[1]).toString(16);
			const lo = ((ipv4Parts[2] << 8) | ipv4Parts[3]).toString(16);
			working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
		}
	}

	const parts = working.split('::');
	if (parts.length > 2) return ip;

	const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
	const right = parts.length === 2 && parts[1] ? parts[1].split(':').filter(Boolean) : [];
	const missing = 8 - (left.length + right.length);
	if (missing < 0) return ip;

	const expanded = [
		...left,
		...Array(parts.length === 2 ? missing : 0).fill('0'),
		...right,
	].map((h) => h.padStart(4, '0'));

	if (expanded.length !== 8) return ip;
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
