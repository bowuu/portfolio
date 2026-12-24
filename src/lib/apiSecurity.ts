// Shared security & cache-control headers for dynamic Cloudflare Worker API routes.
// Static assets receive headers from public/_headers; Worker API responses must set them directly.

export const API_BASE_SECURITY_HEADERS = {
	'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'DENY',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
	'Strict-Transport-Security': 'max-age=31536000',
} as const;

export const API_JSON_SECURITY_HEADERS = {
	...API_BASE_SECURITY_HEADERS,
	'Content-Type': 'application/json',
	'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
} as const;
