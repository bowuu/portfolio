import type { APIRoute } from 'astro';
import { API_JSON_SECURITY_HEADERS, methodNotAllowedResponse } from '../../lib/apiSecurity';

export const prerender = false;

function sanitizeHeader(value: string | null | undefined, maxLen: number): string {
	if (!value) return '';
	return value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

export const GET: APIRoute = async ({ request }) => {
	// 1. Client IP (bounded and stripped of control chars; whitespace-only cf-connecting-ip falls back)
	const cfIp = sanitizeHeader(request.headers.get('cf-connecting-ip'), 64);
	const xForwardedFor = sanitizeHeader(request.headers.get('x-forwarded-for'), 256);
	const forwardedFirst = xForwardedFor ? xForwardedFor.split(',')[0].trim().slice(0, 64) : '';
	const rawIp = cfIp || forwardedFirst || '127.0.0.1';
	const ip = rawIp === '::1' || rawIp === '127.0.0.1' ? '127.0.0.1 (Localhost)' : rawIp;

	// 2. Cloudflare Edge Geolocation & Network
	const cf = (request as Request & { cf?: Partial<IncomingRequestCfProperties> }).cf || {};
	const city = sanitizeHeader(cf.city || request.headers.get('cf-ipcity'), 128);
	const region = sanitizeHeader(cf.region || cf.regionCode || request.headers.get('cf-region'), 128);
	const country = sanitizeHeader(cf.country || request.headers.get('cf-ipcountry'), 64);
	const postalCode = sanitizeHeader(cf.postalCode, 32);

	const locParts = [city, region, postalCode, country].filter(Boolean);
	const location = locParts.length > 0 ? locParts.join(', ') : 'Location unavailable';

	const isp = sanitizeHeader(cf.asOrganization, 128) || (cf.asn ? `AS${cf.asn}` : 'Standard ISP');
	const asn = cf.asn || '';
	const rayId = sanitizeHeader(request.headers.get('cf-ray'), 64);
	const rayParts = rayId.split('-');
	const rayColo = rayParts.length === 2 ? rayParts[1] : '';
	const validRayColo = /^[A-Za-z]{3}$/.test(rayColo) ? rayColo.toUpperCase() : '';
	const rawColo = sanitizeHeader(cf.colo, 16) || validRayColo;
	const colo = rawColo ? `${rawColo} Edge Datacenter` : 'Cloudflare Edge Node';
	const protocol = sanitizeHeader(cf.httpProtocol, 32) || 'HTTP/2';

	// 3. Raw User-Agent (bounded to prevent oversized header echo)
	const userAgent = sanitizeHeader(request.headers.get('user-agent'), 512) || 'Unknown';

	return new Response(
		JSON.stringify({
			ip,
			location,
			city,
			region,
			country,
			postalCode,
			isp,
			asn,
			colo,
			coloCode: rawColo,
			latitude: sanitizeHeader(cf.latitude, 32),
			longitude: sanitizeHeader(cf.longitude, 32),
			protocol,
			tlsVersion: sanitizeHeader(cf.tlsVersion, 32),
			tlsCipher: sanitizeHeader(cf.tlsCipher, 64),
			timezone: sanitizeHeader(cf.timezone, 64),
			rayId,
			serverTime: Date.now(),
			userAgent,
		}),
		{
			status: 200,
			headers: API_JSON_SECURITY_HEADERS,
		}
	);
};

export const HEAD: APIRoute = async () =>
	new Response(null, { status: 200, headers: API_JSON_SECURITY_HEADERS });
export const ALL: APIRoute = async () => methodNotAllowedResponse(['GET', 'HEAD']);
