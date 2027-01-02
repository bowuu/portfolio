// Shared security & cache-control headers for dynamic Cloudflare Worker API routes.
// Static assets receive headers from public/_headers; Worker API responses must set them directly.

export const API_BASE_SECURITY_HEADERS = {
	'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
	'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
	'Cross-Origin-Resource-Policy': 'same-origin',
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'DENY',
	'X-Robots-Tag': 'noindex',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
	'Strict-Transport-Security': 'max-age=31536000',
} as const;

export const API_JSON_SECURITY_HEADERS = {
	...API_BASE_SECURITY_HEADERS,
	'Content-Type': 'application/json',
} as const;

export function methodNotAllowedResponse(allow: readonly string[]): Response {
	return new Response(JSON.stringify({ error: 'Method not allowed' }), {
		status: 405,
		headers: {
			...API_JSON_SECURITY_HEADERS,
			Allow: allow.join(', '),
		},
	});
}
