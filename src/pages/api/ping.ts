import type { APIRoute } from 'astro';
import { API_BASE_SECURITY_HEADERS, methodNotAllowedResponse } from '../../lib/apiSecurity';

export const prerender = false;

function pingResponse(): Response {
	return new Response(null, {
		status: 204,
		headers: {
			...API_BASE_SECURITY_HEADERS,
			'Timing-Allow-Origin': '*',
		},
	});
}

// High-speed, zero-allocation same-origin edge ping probe endpoint
export const GET: APIRoute = async () => pingResponse();
export const HEAD: APIRoute = async () => pingResponse();
export const ALL: APIRoute = async () => methodNotAllowedResponse(['GET', 'HEAD']);
