// src/lib/colo.ts
// Shared Cloudflare Anycast IATA airport-to-city lookup and deduplicated /api/visitor-info fetcher.

export const COLO_NAMES: Record<string, string> = {
	// North America
	ATL: 'Atlanta, GA',
	AUS: 'Austin, TX',
	BOS: 'Boston, MA',
	CLT: 'Charlotte, NC',
	DCA: 'Washington, DC',
	DEN: 'Denver, CO',
	DFW: 'Dallas, TX',
	DTW: 'Detroit, MI',
	EWR: 'Newark, NJ',
	IAD: 'Ashburn, VA',
	IAH: 'Houston, TX',
	JAX: 'Jacksonville, FL',
	JFK: 'New York, NY',
	LAS: 'Las Vegas, NV',
	LAX: 'Los Angeles, CA',
	LGA: 'New York, NY',
	MCI: 'Kansas City, MO',
	MCO: 'Orlando, FL',
	MEX: 'Mexico City, MX',
	MIA: 'Miami, FL',
	MSP: 'Minneapolis, MN',
	ORD: 'Chicago, IL',
	PDX: 'Portland, OR',
	PHL: 'Philadelphia, PA',
	PHX: 'Phoenix, AZ',
	RDU: 'Raleigh, NC',
	SAN: 'San Diego, CA',
	SEA: 'Seattle, WA',
	SFO: 'San Francisco, CA',
	SJC: 'San Jose, CA',
	SLC: 'Salt Lake City, UT',
	STL: 'St. Louis, MO',
	TPA: 'Tampa, FL',
	YUL: 'Montreal, QC',
	YVR: 'Vancouver, BC',
	YYZ: 'Toronto, ON',

	// Europe
	AMS: 'Amsterdam, NL',
	ARN: 'Stockholm, SE',
	BCN: 'Barcelona, ES',
	BER: 'Berlin, DE',
	BRU: 'Brussels, BE',
	CDG: 'Paris, FR',
	CPH: 'Copenhagen, DK',
	DUB: 'Dublin, IE',
	FRA: 'Frankfurt, DE',
	HEL: 'Helsinki, FI',
	LHR: 'London, UK',
	LIS: 'Lisbon, PT',
	MAD: 'Madrid, ES',
	MAN: 'Manchester, UK',
	MRS: 'Marseille, FR',
	MUC: 'Munich, DE',
	MXP: 'Milan, IT',
	OSL: 'Oslo, NO',
	PRG: 'Prague, CZ',
	VIE: 'Vienna, AT',
	WAW: 'Warsaw, PL',
	ZRH: 'Zurich, CH',

	// Asia-Pacific
	AKL: 'Auckland, NZ',
	BKK: 'Bangkok, TH',
	BLR: 'Bengaluru, IN',
	BOM: 'Mumbai, IN',
	CGK: 'Jakarta, ID',
	DEL: 'New Delhi, IN',
	HKG: 'Hong Kong',
	HND: 'Tokyo, JP',
	ICN: 'Seoul, KR',
	KIX: 'Osaka, JP',
	KUL: 'Kuala Lumpur, MY',
	MEL: 'Melbourne, AU',
	MNL: 'Manila, PH',
	NRT: 'Tokyo, JP',
	SIN: 'Singapore',
	SYD: 'Sydney, AU',
	TPE: 'Taipei, TW',

	// South America, Africa & Middle East
	BOG: 'Bogotá, CO',
	DXB: 'Dubai, AE',
	EZE: 'Buenos Aires, AR',
	GRU: 'São Paulo, BR',
	JNB: 'Johannesburg, ZA',
	SCL: 'Santiago, CL',
	TLV: 'Tel Aviv, IL',
};

/**
 * Computes great-circle distance (km) between two WGS84 latitude/longitude pairs.
 */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const R = 6371;
	const dLat = ((lat2 - lat1) * Math.PI) / 180;
	const dLon = ((lon2 - lon1) * Math.PI) / 180;
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
	return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface VisitorInfoResponse {
	ip?: string;
	location?: string;
	city?: string;
	region?: string;
	country?: string;
	postalCode?: string;
	isp?: string;
	asn?: number | string;
	colo?: string;
	coloCode?: string;
	latitude?: string | number;
	longitude?: string | number;
	protocol?: string;
	tlsVersion?: string;
	tlsCipher?: string;
	timezone?: string;
	rayId?: string;
	serverTime?: number;
	userAgent?: string;
}

const VISITOR_INFO_TIMEOUT_MS = 4000;

/**
 * Reuse a single in-flight/resolved /api/visitor-info promise across NetworkTest and Debug telemetry.
 */
export function getVisitorInfoCached(options?: { forceRefresh?: boolean }): Promise<VisitorInfoResponse | null> {
	if (typeof window === 'undefined') return Promise.resolve(null);
	const win = window as Window & { __visitorInfoPromise?: Promise<VisitorInfoResponse | null> };
	if (options?.forceRefresh) {
		win.__visitorInfoPromise = undefined;
	}
	if (!win.__visitorInfoPromise) {
		const controller = new AbortController();
		const timer = globalThis.setTimeout(() => controller.abort(), VISITOR_INFO_TIMEOUT_MS);
		const reqPromise = fetch('/api/visitor-info', { cache: 'no-store', signal: controller.signal })
			.then((res) => (res.ok ? (res.json() as Promise<VisitorInfoResponse>) : null))
			.catch(() => null)
			.finally(() => {
				globalThis.clearTimeout(timer);
			})
			.then((data) => {
				if (!data && win.__visitorInfoPromise === reqPromise) {
					win.__visitorInfoPromise = undefined;
				}
				return data;
			});
		win.__visitorInfoPromise = reqPromise;
	}
	return win.__visitorInfoPromise;
}
