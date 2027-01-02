// src/lib/telemetry.ts
// Real-time client-side hardware, display, media, GPU & Cloudflare edge telemetry inspector

import { escapeHtml, isSectionOpen, openModalFocus, closeModalFocus, hasActiveModal, requestElementFullscreen, exitAnyFullscreen } from './ui';
import { pushModalHistory, popModalHistory } from './modalHistory';
import { COLO_NAMES, getVisitorInfoCached, haversineKm } from './colo';
import { COLO_COORDS } from './coloCoords';

const STANDARD_SCALES = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3];
const STANDARD_RATES = [60, 75, 90, 100, 120, 144, 165, 180, 200, 240, 280, 360, 480, 500, 540];

function formatByteSize(bytes: number | undefined): string {
	if (!bytes || !Number.isFinite(bytes)) return '--';
	const gib = 1024 * 1024 * 1024;
	const mib = 1024 * 1024;
	if (bytes >= gib) {
		return `${(bytes / gib).toFixed(1)} GB`;
	}
	return `${Math.round(bytes / mib)} MB`;
}

async function fetchTextWithTimeout(url: string, timeoutMs = 3000): Promise<string> {
	const controller = new AbortController();
	const timer = window.setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(url, { signal: controller.signal });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.text();
	} finally {
		window.clearTimeout(timer);
	}
}

export function detectGPU(): string {
	let canvas: HTMLCanvasElement | null = null;
	let gl: WebGLRenderingContext | null = null;
	try {
		canvas = document.createElement('canvas');
		const ctx = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
		if (!ctx || !(ctx instanceof WebGLRenderingContext)) {
			return 'Hardware Accelerated (WebGL unavailable)';
		}
		gl = ctx;
		const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
		if (!debugInfo) {
			return 'Hardware Accelerated GPU';
		}
		const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
		if (!renderer) return 'Hardware Accelerated GPU';

		const angleMatch = String(renderer).match(/ANGLE \([^,]+,\s*([^,]+)/);
		const raw = angleMatch && angleMatch[1] ? angleMatch[1] : String(renderer);
		let cleaned = raw
			.replace(/^ANGLE Metal Renderer:\s*/i, '')
			.replace(/\sDirect3D.*$/, '')
			.replace(/\s*\((?:0x)?[0-9a-fA-F]{4,8}\)/g, '')
			.replace(/\s*\((?:TM|tm|R|r)\)/gi, '')
			.replace(/[™®]/g, '')
			.replace(/(?<!^Apple)\s+GPU$/i, '')
			.replace(/,?\s*or similar\b[\s.]*/gi, '')
			.replace(/^Mesa (?:DRI )?/i, '')
			.replace(/\s+/g, ' ')
			.trim();

		if (/^Adreno\b/i.test(cleaned)) {
			cleaned = 'Qualcomm ' + cleaned;
		}
		return cleaned || 'Hardware Accelerated GPU';
	} catch {
		return 'Generic Graphics Accelerator';
	} finally {
		try {
			gl?.getExtension('WEBGL_lose_context')?.loseContext();
		} catch {}
		if (canvas) {
			canvas.width = 0;
			canvas.height = 0;
		}
	}
}

function formatArch(archHint?: string, bitness?: string, fallback = 'x86_64'): string {
	const a = (archHint || '').toLowerCase();
	if (a.includes('arm64') || a.includes('aarch64') || (a === 'arm' && bitness === '64')) return 'ARM64';
	if (a === 'arm') return 'ARM';
	if (a === 'x86' && bitness === '32') return 'x86';
	if (a === 'x86' || a === 'x86_64' || a === 'amd64') return bitness === '32' ? 'x86' : 'x86_64';
	return fallback;
}

function buildOSDisplay(osName: string, version: string, arch: string): string {
	const main = version ? `${osName} ${version}` : osName;
	return arch ? `${main} (${arch})` : main;
}

function detectOS(gpu: string): { display: string; tooltip: string } {
	const ua = navigator.userAgent;
	const navData = (navigator as any).userAgentData;
	const platform = navData?.platform || navigator.platform || '';
	const isMobileARM = /(Adreno|Mali|Immortalis|Xclipse|PowerVR)/i.test(gpu);
	const hasTouch = (navigator.maxTouchPoints && navigator.maxTouchPoints > 1) || 'ontouchstart' in window;

	// 1. Android
	if (/Android (\d+(\.\d+)?)/i.test(ua)) {
		const match = ua.match(/Android (\d+(\.\d+)?)/i);
		const ver = match ? match[1] : '';
		const isTablet = hasTouch && !/Mobile/i.test(ua);
		const modelMatch = ua.match(/\((?:Linux; Android[^;]+;\s*)([a-zA-Z0-9\-_ ]+)\s+Build/i);
		const model = modelMatch ? modelMatch[1].trim() : isTablet ? 'Tablet' : '';
		return {
			display: buildOSDisplay('Android', ver, 'ARM64'),
			tooltip: model
				? `Device model: ${model} (via User-Agent)`
				: isTablet
					? 'Form factor: Android Tablet'
					: 'Form factor: Android Phone',
		};
	}

	// Android Tablet in Desktop Site mode (require mobile ARM GPU or explicit Android UA — never bare touch on Linux laptops)
	if ((/Linux/i.test(ua) || /Linux/i.test(platform)) && (isMobileARM || /Android/i.test(ua))) {
		return {
			display: buildOSDisplay('Android', '', 'ARM64'),
			tooltip: 'Form factor: Android Tablet',
		};
	}

	// 2. iOS / iPadOS
	if (/iPhone OS (\d+[._]\d+)/.test(ua)) {
		const match = ua.match(/iPhone OS (\d+[._]\d+)/);
		const ver = match ? match[1].replace('_', '.') : '';
		return {
			display: buildOSDisplay('iOS', ver, 'ARM64'),
			tooltip: 'Apple iPhone (iOS WebKit environment)',
		};
	}
	if (/iPad/.test(ua) || (ua.includes('Macintosh') && hasTouch)) {
		return {
			display: buildOSDisplay('iPadOS', '', 'ARM64'),
			tooltip: 'Apple iPad (iPadOS WebKit environment)',
		};
	}

	// 3. macOS
	if (/Macintosh; Intel Mac OS X (\d+[._]\d+)/.test(ua) || /Macintosh/i.test(ua) || platform === 'MacIntel') {
		const match = ua.match(/Macintosh; Intel Mac OS X (\d+[._]\d+)/);
		let ver = match ? match[1].replace(/_/g, '.') : '';
		const isAppleSilicon = /Apple/i.test(gpu);
		if (isAppleSilicon || ver === '10.15') {
			ver = '';
		}
		return {
			display: buildOSDisplay('macOS', ver, isAppleSilicon ? 'ARM64' : 'x86_64'),
			tooltip: isAppleSilicon
				? 'Apple Silicon architecture detected via WebGL Metal GPU renderer.'
				: 'Intel x86_64 Mac architecture.',
		};
	}

	// 4. Windows
	if (/Windows NT 10\.0/.test(ua) || platform === 'Windows') {
		const isLaptop = /Laptop|Mobile/i.test(gpu);
		return {
			display: buildOSDisplay('Windows', '10 / 11', 'x86_64'),
			tooltip: isLaptop
				? 'Laptop chassis inferred from mobile GPU. Detected via User-Agent.'
				: 'Desktop PC architecture detected via User-Agent.',
		};
	}

	// 5. ChromeOS
	if (/CrOS/i.test(ua)) {
		const isArm = /arm|aarch64/i.test(ua);
		return {
			display: buildOSDisplay('ChromeOS', '', isArm ? 'ARM64' : 'x86_64'),
			tooltip: 'Chromebook (ChromeOS Linux kernel).',
		};
	}

	// 6. Desktop GNU/Linux (x86_64 or ARM64 workstation)
	if (/Linux/i.test(ua) || /Linux/i.test(platform)) {
		const isArmLinux = /aarch64|arm64|armv8/i.test(ua) || /aarch64|arm64|armv8/i.test(platform);
		return {
			display: buildOSDisplay('GNU/Linux', '', isArmLinux ? 'ARM64' : 'x86_64'),
			tooltip: isArmLinux
				? 'ARM64 Linux workstation detected via User-Agent.'
				: 'Linux workstation detected via User-Agent.',
		};
	}

	return {
		display: platform || 'Unknown OS',
		tooltip: 'Platform detected via navigator.platform / navigator.userAgent.',
	};
}

let heavyProbesStarter: (() => Promise<void>) | null = null;

export function triggerHeavyTelemetryProbes(): Promise<void> {
	return heavyProbesStarter ? heavyProbesStarter() : Promise.resolve();
}

export interface MediaEncodingProbeConfig {
	type: 'webrtc' | 'record';
	video: {
		contentType: string;
		width: number;
		height: number;
		bitrate: number;
		framerate: number;
	};
}

/**
 * Probe MediaCapabilities.encodingInfo using WebRTC configs first (avoiding
 * Chromium's MediaRecorder muxer check on type: 'record'), falling back to
 * 'record' only if every 'webrtc' config throws or reports unsupported.
 * Returns true for power-efficient HW, false for supported software fallback,
 * and null when unsupported or power-efficiency cannot be determined.
 */
export async function probeMcEncoderPower(
	mediaCapabilities: { encodingInfo?: (config: any) => Promise<any> } | undefined,
	webrtcConfigs: Array<MediaEncodingProbeConfig & { type: 'webrtc' }>,
	recordConfigs: Array<MediaEncodingProbeConfig & { type: 'record' }>
): Promise<boolean | null> {
	if (!mediaCapabilities?.encodingInfo) return null;

	let sawWebrtcSupported = false;
	let sawWebrtcSwOnly = false;
	for (const cfg of webrtcConfigs) {
		try {
			const res = await mediaCapabilities.encodingInfo(cfg);
			if (res?.supported) {
				sawWebrtcSupported = true;
				if (res.powerEfficient === true) return true;
				if (res.powerEfficient === false) sawWebrtcSwOnly = true;
			}
		} catch {}
	}
	if (sawWebrtcSupported) {
		return sawWebrtcSwOnly ? false : null;
	}

	let sawSwOnly = false;
	for (const cfg of recordConfigs) {
		try {
			const res = await mediaCapabilities.encodingInfo(cfg);
			if (res?.supported) {
				if (res.powerEfficient === true) return true;
				if (res.powerEfficient === false) sawSwOnly = true;
			}
		} catch {}
	}
	return sawSwOnly ? false : null;
}

export function buildWebrtcEncoderContentTypes(codecKey: string, codec?: string): string[] {
	if (codecKey === 'avc') {
		const list: string[] = [];
		const match = codec ? /^avc1\.([0-9a-f]{6})$/i.exec(codec) : null;
		if (match) {
			const plid = match[1].toLowerCase();
			list.push(
				`video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=${plid}`,
				`video/H264; profile-level-id=${plid}`
			);
		} else {
			list.push(
				'video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=64002a',
				'video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=4d002a',
				'video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=42002a',
				'video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=640028',
				'video/H264; level-asymmetry-allowed=1; packetization-mode=1; profile-level-id=42e01f'
			);
		}
		list.push('video/H264');
		return list;
	}
	if (codecKey === 'vp9') return ['video/VP9; profile-id=0', 'video/VP9'];
	if (codecKey === 'hevc') return ['video/H265'];
	if (codecKey === 'av1') return ['video/AV1'];
	return [];
}

export function initTelemetry(): void {
	const debugSection = document.getElementById('debug');
	if (!debugSection || debugSection.dataset.bound === '1') return;
	debugSection.dataset.bound = '1';

	const ipv4El = document.getElementById('t-ipv4');
	const ipv6El = document.getElementById('t-ipv6');
	const legacyIpEl = document.getElementById('t-ip');
	const locEl = document.getElementById('t-location');
	const edgeEl = document.getElementById('t-edge');
	const retryVisitorBtn = document.getElementById('retry-visitor-info-btn') as HTMLButtonElement | null;
	const ispEl = document.getElementById('t-isp');
	const openMapBtn = document.getElementById('open-map-btn') as HTMLButtonElement | null;

	const osEl = document.getElementById('t-os');
	const cpuEl = document.getElementById('t-cpu');
	const ramEl = document.getElementById('t-ram');
	const gpuEl = document.getElementById('t-gpu');
	const openWebgpuBtn = document.getElementById('open-webgpu-btn') as HTMLButtonElement | null;

	const displayEl = document.getElementById('t-display');
	const refreshEl = document.getElementById('t-refresh');
	const orientEl = document.getElementById('t-orientation');
	const touchEl = document.getElementById('t-touch');

	const audioEl = document.getElementById('t-audio');
	const codecsEl = document.getElementById('t-codecs');
	const encoderEl = document.getElementById('t-encoder');
	const drmEl = document.getElementById('t-drm');

	// --- Dual-stack IP rendering ---
	let currentIpv4 = '';
	let currentIpv6 = '';
	let isIpv6Expanded = false;

	function formatCompactIpv6(addr: string): string {
		if (addr.length <= 18) return addr;
		if (addr.endsWith('::')) {
			const head = addr.slice(0, -2).split(':').filter(Boolean);
			if (head.length >= 2) {
				return `${head[0]}:${head[1]}:…::`;
			}
		}
		const parts = addr.split(':').filter(Boolean);
		if (parts.length >= 4) {
			return `${parts[0]}:${parts[1]}:…:${parts[parts.length - 1]}`;
		}
		return `${addr.slice(0, 10)}…${addr.slice(-5)}`;
	}

	function renderIpDisplay() {
		if (ipv4El) ipv4El.textContent = currentIpv4 || 'Detecting...';
		if (ipv6El) {
			if (currentIpv6 === 'none') {
				ipv6El.classList.remove('ip-toggleable', 'ip-expanded');
				ipv6El.removeAttribute('title');
				ipv6El.removeAttribute('role');
				ipv6El.removeAttribute('tabindex');
				ipv6El.removeAttribute('aria-expanded');
				ipv6El.innerHTML = '<span class="ip-disabled">No IPv6 detected</span>';
			} else if (currentIpv6 === 'unavailable') {
				ipv6El.classList.remove('ip-toggleable', 'ip-expanded');
				ipv6El.removeAttribute('title');
				ipv6El.removeAttribute('role');
				ipv6El.removeAttribute('tabindex');
				ipv6El.removeAttribute('aria-expanded');
				ipv6El.innerHTML = '<span class="ip-disabled">Unavailable</span>';
			} else if (!currentIpv6) {
				ipv6El.classList.remove('ip-toggleable', 'ip-expanded');
				ipv6El.removeAttribute('title');
				ipv6El.removeAttribute('role');
				ipv6El.removeAttribute('tabindex');
				ipv6El.removeAttribute('aria-expanded');
				ipv6El.textContent = 'Detecting...';
			} else {
				const needsCompact = currentIpv6.length > 18;
				ipv6El.classList.toggle('ip-toggleable', needsCompact);
				ipv6El.classList.toggle('ip-expanded', needsCompact && isIpv6Expanded);
				if (needsCompact) {
					ipv6El.textContent = isIpv6Expanded ? currentIpv6 : formatCompactIpv6(currentIpv6);
					ipv6El.title = isIpv6Expanded
						? `${currentIpv6} (Click to collapse)`
						: `${currentIpv6} (Click to show full IPv6)`;
					ipv6El.setAttribute('role', 'button');
					ipv6El.setAttribute('tabindex', '0');
					ipv6El.setAttribute('aria-expanded', String(isIpv6Expanded));
				} else {
					ipv6El.textContent = currentIpv6;
					ipv6El.removeAttribute('title');
					ipv6El.removeAttribute('role');
					ipv6El.removeAttribute('tabindex');
					ipv6El.removeAttribute('aria-expanded');
				}
			}
		}
		if (legacyIpEl) {
			legacyIpEl.textContent =
				currentIpv4 ||
				(currentIpv6 !== 'none' && currentIpv6 !== 'unavailable' ? currentIpv6 : '') ||
				'Detected at edge';
		}
	}

	if (ipv6El) {
		const toggleIpv6 = () => {
			if (!currentIpv6 || currentIpv6 === 'none' || currentIpv6 === 'unavailable' || currentIpv6.length <= 18) return;
			isIpv6Expanded = !isIpv6Expanded;
			renderIpDisplay();
		};
		ipv6El.addEventListener('click', toggleIpv6);
		ipv6El.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				toggleIpv6();
			}
		});
	}

	// --- OpenStreetMap Applet ---
	let currentMapTheme: 'dark' | 'light' = 'dark';
	let userOverrodeMapTheme = false;

	function setMapTheme(theme: 'dark' | 'light', isUserAction = false) {
		currentMapTheme = theme;
		if (isUserAction) userOverrodeMapTheme = true;

		const dialog = document.getElementById('map-applet-dialog');
		const darkBtn = document.getElementById('map-theme-dark-btn');
		const lightBtn = document.getElementById('map-theme-light-btn');
		if (dialog) dialog.setAttribute('data-map-theme', theme);
		if (darkBtn && lightBtn) {
			darkBtn.classList.toggle('active', theme === 'dark');
			darkBtn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
			lightBtn.classList.toggle('active', theme === 'light');
			lightBtn.setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
		}
	}

	document.getElementById('map-theme-dark-btn')?.addEventListener('click', () => setMapTheme('dark', true));
	document.getElementById('map-theme-light-btn')?.addEventListener('click', () => setMapTheme('light', true));

	const mapThemeObserver = new MutationObserver(() => {
		if (!userOverrodeMapTheme) {
			const isSiteDark = document.documentElement.getAttribute('data-theme') === 'dark';
			setMapTheme(isSiteDark ? 'dark' : 'light', false);
		}
	});
	mapThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

	interface MapAppletOptions {
		lat: number;
		lon: number;
		locName: string;
		edgeLat?: number;
		edgeLon?: number;
		edgeName?: string;
	}

	let leafletMap: any = null;
	let leafletTileLayer: any = null;
	let leafletLayerGroup: any = null;
	let leafletPromise: Promise<any> | null = null;
	let invalidateRafId: number | null = null;
	let invalidateTimers: number[] = [];
	let tileLoadedAny = false;
	let tileErrorCount = 0;

	function cancelInvalidateSize() {
		if (invalidateRafId !== null) {
			cancelAnimationFrame(invalidateRafId);
			invalidateRafId = null;
		}
		for (const id of invalidateTimers) {
			window.clearTimeout(id);
		}
		invalidateTimers = [];
	}

	function scheduleInvalidateSize() {
		cancelInvalidateSize();
		if (!leafletMap) return;
		invalidateRafId = requestAnimationFrame(() => {
			invalidateRafId = null;
			leafletMap?.invalidateSize();
		});
		invalidateTimers.push(
			window.setTimeout(() => leafletMap?.invalidateSize(), 120),
			window.setTimeout(() => leafletMap?.invalidateSize(), 300)
		);
	}

	function ensureLeaflet(): Promise<typeof import('leaflet')> {
		if (!leafletPromise) {
			leafletPromise = Promise.all([
				import('leaflet'),
				import('leaflet/dist/leaflet.css?inline'),
			])
				.then(([L, cssMod]) => {
					if (!document.getElementById('leaflet-css')) {
						const style = document.createElement('style');
						style.id = 'leaflet-css';
						// Replace unused default-icon / layer-control relative image URLs cleanly
						style.textContent = (cssMod.default || '').replace(
							/url\((['"]?)images\/[^)]+\1\)/g,
							'none'
						);
						document.head.appendChild(style);
					}
					return (L as any).default ?? L;
				})
				.catch((err) => {
					leafletPromise = null;
					throw err;
				});
		}
		return leafletPromise;
	}

	function prewarmMapDns() {
		if (document.querySelector('link[rel="dns-prefetch"][href*="openstreetmap.org"]')) return;
		['https://www.openstreetmap.org', 'https://tile.openstreetmap.org'].forEach((href) => {
			const link = document.createElement('link');
			link.rel = 'dns-prefetch';
			link.href = href;
			document.head.appendChild(link);
		});
	}

	let mapOpenSeq = 0;

	async function openMapApplet(opts: MapAppletOptions) {
		const seq = ++mapOpenSeq;
		const { lat, lon, locName, edgeLat, edgeLon, edgeName } = opts;
		const isRoute = edgeLat !== undefined && edgeLon !== undefined && !!edgeName;
		const modal = document.getElementById('map-applet-modal');
		const canvas = document.getElementById('map-applet-canvas');
		const loader = document.getElementById('map-applet-loader');
		const titleEl = document.getElementById('map-applet-title');
		const coordsEl = document.getElementById('map-coords-badge');
		const footerLocEl = document.getElementById('map-footer-loc');
		const extLink = document.getElementById('map-external-link') as HTMLAnchorElement | null;
		const closeBtn = document.getElementById('map-applet-close-btn') as HTMLElement | null;
		if (!modal || !canvas) return;

		prewarmMapDns();

		if (!userOverrodeMapTheme) {
			const isSiteDark = document.documentElement.getAttribute('data-theme') === 'dark';
			setMapTheme(isSiteDark ? 'dark' : 'light', false);
		} else {
			setMapTheme(currentMapTheme, false);
		}

		if (titleEl) {
			titleEl.textContent = isRoute ? 'Edge Datacenter Distance' : 'Edge Geolocation Map';
		}

		if (coordsEl) {
			if (isRoute) {
				const km = haversineKm(lat, lon, edgeLat!, edgeLon!);
				const mi = km * 0.621371;
				coordsEl.textContent = `~${Math.round(km)} km (${Math.round(mi)} mi)`;
			} else {
				const latDir = lat >= 0 ? 'N' : 'S';
				const lonDir = lon >= 0 ? 'E' : 'W';
				coordsEl.textContent = `${Math.abs(lat).toFixed(4)}° ${latDir}, ${Math.abs(lon).toFixed(4)}° ${lonDir}`;
			}
		}

		if (footerLocEl) {
			footerLocEl.textContent = isRoute ? `${edgeName} ↔ ${locName}` : locName;
		}
		if (extLink) {
			const targetLat = isRoute ? edgeLat! : lat;
			const targetLon = isRoute ? edgeLon! : lon;
			extLink.href = `https://www.openstreetmap.org/?mlat=${targetLat.toFixed(5)}&mlon=${targetLon.toFixed(5)}#map=10/${targetLat.toFixed(5)}/${targetLon.toFixed(5)}`;
		}

		modal.classList.remove('hidden');
		openModalFocus(modal, closeBtn);
		document.documentElement.style.overflow = 'hidden';
		pushModalHistory('map-modal', closeMapApplet);

		const spinnerEl = loader?.querySelector('.map-spinner') as HTMLElement | null;
		const loaderMsgEl = loader?.querySelector('span');
		if (loader) {
			loader.style.display = 'flex';
			if (spinnerEl) spinnerEl.style.display = '';
			if (loaderMsgEl) loaderMsgEl.textContent = 'Loading OpenStreetMap...';
		}
		try {
			const L = await ensureLeaflet();
			if (seq !== mapOpenSeq || modal.classList.contains('hidden')) return;
			if (!leafletMap) {
				leafletMap = L.map(canvas, { zoomControl: true, attributionControl: true });
				leafletTileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
					maxZoom: 18,
					attribution: '&copy; OpenStreetMap',
				});
				leafletTileLayer.on('tileload', () => {
					tileLoadedAny = true;
					tileErrorCount = 0;
					if (loader) loader.style.display = 'none';
				});
				leafletTileLayer.on('tileerror', () => {
					tileErrorCount++;
					if ((!tileLoadedAny && tileErrorCount >= 2) || tileErrorCount >= 4) {
						if (loader) {
							loader.style.display = 'flex';
							if (spinnerEl) spinnerEl.style.display = 'none';
							if (loaderMsgEl) loaderMsgEl.textContent = 'Map tiles could not load. Use "Open in OSM" below.';
						}
					}
				});
				leafletTileLayer.addTo(leafletMap);
				leafletLayerGroup = L.layerGroup().addTo(leafletMap);
			} else {
				tileErrorCount = 0;
				tileLoadedAny = false;
			}
			leafletLayerGroup.clearLayers();

			const userMarker = L.circleMarker([lat, lon], {
				radius: 7,
				color: '#38bdf8',
				fillColor: '#0ea5e9',
				fillOpacity: 0.9,
				weight: 2,
			}).bindPopup(`<strong>Your Approximate Location</strong><br>${escapeHtml(locName)}`);
			userMarker.addTo(leafletLayerGroup);

			if (isRoute) {
				const edgeMarker = L.circleMarker([edgeLat!, edgeLon!], {
					radius: 8,
					color: '#fb923c',
					fillColor: '#f97316',
					fillOpacity: 0.95,
					weight: 2,
				}).bindPopup(`<strong>${escapeHtml(edgeName!)}</strong><br>Cloudflare Anycast PoP`);
				edgeMarker.addTo(leafletLayerGroup);

				L.polyline(
					[
						[lat, lon],
						[edgeLat!, edgeLon!],
					],
					{ color: '#f97316', weight: 3, dashArray: '6, 8', opacity: 0.9 }
				).addTo(leafletLayerGroup);

				const bounds = L.latLngBounds([
					[lat, lon],
					[edgeLat!, edgeLon!],
				]);
				leafletMap.fitBounds(bounds, { padding: [48, 48], maxZoom: 11 });
			} else {
				leafletMap.setView([lat, lon], 12);
			}

			scheduleInvalidateSize();
			// Hide spinner once tiles load (or immediately if tiles are already cached in DOM)
			const hasLoadedTile = canvas.querySelector('.leaflet-tile-loaded') !== null;
			if (loader && hasLoadedTile) loader.style.display = 'none';
		} catch {
			if (seq !== mapOpenSeq || modal.classList.contains('hidden')) return;
			if (loader) {
				loader.style.display = 'flex';
				if (spinnerEl) spinnerEl.style.display = 'none';
				if (loaderMsgEl) loaderMsgEl.textContent = 'Map engine failed to load. Try "Open in OSM" below.';
			}
		}
	}

	let mapNativeFsActive = false;

	function updateMapMaximizeUi(maximized: boolean) {
		const modal = document.getElementById('map-applet-modal');
		const maxBtn = document.getElementById('map-applet-maximize-btn');
		const iconMax = document.getElementById('map-icon-maximize');
		const iconRestore = document.getElementById('map-icon-restore');
		modal?.classList.toggle('is-maximized', maximized);
		iconMax?.classList.toggle('hidden', maximized);
		iconRestore?.classList.toggle('hidden', !maximized);
		if (maxBtn) {
			maxBtn.title = maximized ? 'Restore window size' : 'Maximize to Fullscreen';
			maxBtn.setAttribute('aria-label', maxBtn.title);
		}
		scheduleInvalidateSize();
	}

	async function toggleMapMaximize() {
		const modal = document.getElementById('map-applet-modal');
		if (!modal) return;
		const currentlyMaximized = !!document.fullscreenElement || modal.classList.contains('is-maximized');
		const target = !currentlyMaximized;
		if (target) {
			updateMapMaximizeUi(true);
			const entered = await requestElementFullscreen(modal);
			if (entered && modal.classList.contains('hidden')) {
				await exitAnyFullscreen(modal);
			}
		} else {
			mapNativeFsActive = false;
			void exitAnyFullscreen(modal);
			updateMapMaximizeUi(false);
		}
	}

	function closeMapApplet() {
		mapOpenSeq++;
		const modal = document.getElementById('map-applet-modal');
		if (!modal || modal.classList.contains('hidden')) return;
		cancelInvalidateSize();
		mapNativeFsActive = false;
		if (document.fullscreenElement === modal) {
			void exitAnyFullscreen(modal);
		}
		updateMapMaximizeUi(false);
		closeModalFocus(modal);
		modal.classList.add('hidden');
		if (!hasActiveModal()) {
			document.documentElement.style.overflow = '';
		}
		popModalHistory('map-modal');
	}

	document.addEventListener('fullscreenchange', () => {
		const modal = document.getElementById('map-applet-modal');
		if (!modal || modal.classList.contains('hidden')) return;
		const fsEl = document.fullscreenElement;
		if (fsEl === modal) {
			mapNativeFsActive = true;
			updateMapMaximizeUi(true);
		} else if (mapNativeFsActive && !fsEl) {
			mapNativeFsActive = false;
			updateMapMaximizeUi(false);
		}
	});

	document.getElementById('map-applet-min-btn')?.addEventListener('click', closeMapApplet);
	document.getElementById('map-applet-maximize-btn')?.addEventListener('click', toggleMapMaximize);
	document.getElementById('map-applet-close-btn')?.addEventListener('click', closeMapApplet);
	document.getElementById('map-applet-backdrop')?.addEventListener('click', closeMapApplet);

	// --- 1. GPU & WebGPU Inspector (deferred until heavy probes run) ---
	let gpuString = '';
	const isFirefox = /Firefox/i.test(navigator.userAgent);
	let isFirefoxSpoofed = false;
	const navDataInit = (navigator as any).userAgentData;
	const hasTouchInit = (navigator.maxTouchPoints && navigator.maxTouchPoints > 1) || 'ontouchstart' in window;
	const uaInit = navigator.userAgent;

	function applyOsHints(gpu: string) {
		if (!osEl) return;
		const osInfo = detectOS(gpu);
		osEl.textContent = osInfo.display;
		osEl.title = osInfo.tooltip;

		const isMobileARM = /(Adreno|Mali|Immortalis|Xclipse|PowerVR)/i.test(gpu);
		if (navDataInit && navDataInit.getHighEntropyValues) {
			navDataInit
				.getHighEntropyValues(['platform', 'platformVersion', 'architecture', 'bitness', 'model'])
				.then((hints: any) => {
					if (hints.platform === 'Windows') {
						const major = parseInt(hints.platformVersion?.split('.')[0] || '0', 10);
						const winVer = major >= 13 ? '11' : major >= 1 ? '10' : '';
						const arch = formatArch(hints.architecture, hints.bitness, 'x86_64');
						const isLaptop = /Laptop|Mobile/i.test(gpu);
						osEl.textContent = buildOSDisplay('Windows', winVer, arch);
						osEl.title = isLaptop
							? 'Laptop chassis inferred from mobile GPU. Detected via User-Agent Client Hints.'
							: 'Desktop PC architecture detected via User-Agent Client Hints.';
					} else if (
						hints.platform === 'Android' ||
						/Android/i.test(uaInit) ||
						(/Linux/i.test(hints.platform || '') && isMobileARM)
					) {
						let ver = hints.platformVersion ? hints.platformVersion.split('.')[0] : '';
						if (!ver) {
							const match = uaInit.match(/Android (\d+(\.\d+)?)/i);
							if (match) ver = match[1];
						}
						const isTablet = (hasTouchInit && !/Mobile/i.test(uaInit)) || /Tablet/i.test(uaInit);
						const model = hints.model || '';
						const arch = formatArch(hints.architecture, hints.bitness, 'ARM64');
						osEl.textContent = buildOSDisplay('Android', ver, arch);
						osEl.title = model
							? model.startsWith('SM-')
								? `Samsung Device: ${model} (via User-Agent Client Hints)`
								: `Device model: ${model} (via User-Agent Client Hints)`
							: isTablet
								? 'Form factor: Android Tablet'
								: 'Form factor: Android Phone';
					} else if (hints.platform === 'Linux') {
						const isArmLinux = /arm|aarch64/i.test(hints.architecture || '');
						const arch = formatArch(hints.architecture, hints.bitness, isArmLinux ? 'ARM64' : 'x86_64');
						osEl.textContent = buildOSDisplay('GNU/Linux', '', arch);
						osEl.title = `${arch} Linux workstation environment detected via User-Agent Client Hints.`;
					} else if (hints.platform === 'macOS') {
						const isAppleSilicon = /Apple/i.test(gpu) || /arm/i.test(hints.architecture || '');
						const arch = formatArch(hints.architecture, hints.bitness, isAppleSilicon ? 'ARM64' : 'x86_64');
						osEl.textContent = buildOSDisplay('macOS', '', arch);
						osEl.title = isAppleSilicon
							? 'Apple Silicon architecture detected via WebGL Metal GPU renderer.'
							: 'Intel x86_64 Mac detected via User-Agent Client Hints.';
					}
				})
				.catch(() => {});
		}
	}

	function ensureGpuString(): string {
		if (!gpuString) {
			gpuString = detectGPU();
			isFirefoxSpoofed = isFirefox && /GTX 980/i.test(gpuString);
			if (gpuEl) {
				gpuEl.textContent = gpuString;
				gpuEl.title = isFirefoxSpoofed
					? 'Unmasked GPU: NVIDIA GeForce GTX 980. Note: Firefox Resist Fingerprinting (RFP) masks modern discrete GPUs as a GTX 980 to protect user privacy.'
					: 'Unmasked GPU renderer queried via WebGL WEBGL_debug_renderer_info extension.';
			}
			applyOsHints(gpuString);
		}
		return gpuString;
	}

	const webgpuModal = document.getElementById('webgpu-applet-modal');
	const webgpuCloseBtn = document.getElementById('webgpu-applet-close-btn') as HTMLElement | null;
	const webgpuBadge = document.getElementById('webgpu-backend-badge');
	const webgpuSpecsGrid = document.getElementById('webgpu-specs-grid');
	const webgpuFooterVendor = document.getElementById('webgpu-footer-vendor');

	function closeWebgpuModal() {
		if (!webgpuModal || webgpuModal.classList.contains('hidden')) return;
		closeModalFocus(webgpuModal);
		webgpuModal.classList.add('hidden');
		if (!hasActiveModal()) {
			document.documentElement.style.overflow = '';
		}
		popModalHistory('webgpu-modal');
	}

	webgpuCloseBtn?.addEventListener('click', closeWebgpuModal);
	document.getElementById('webgpu-applet-backdrop')?.addEventListener('click', closeWebgpuModal);

	interface WebgpuInfoCache {
		vendor: string;
		arch: string;
		description: string;
		backend: string;
		isFallbackAdapter: boolean;
		maxWorkgroupInvocations: number;
		maxWorkgroupX: number;
		maxWorkgroupY: number;
		maxWorkgroupZ: number;
		maxStorageBuffer: string;
		maxTexture2D: string;
		features: {
			hasF16: boolean;
			hasBC: boolean;
			hasASTC: boolean;
			hasETC2: boolean;
			hasTimestamp: boolean;
		};
	}

	let webgpuInfoCache: WebgpuInfoCache | null = null;
	let webgpuProbing = false;

	function renderWebgpuSpecs() {
		const activeGpu = gpuString || 'Hardware Graphics';
		if (webgpuProbing && !webgpuInfoCache) {
			if (webgpuBadge) webgpuBadge.textContent = 'WebGPU ▪ Probing';
			if (webgpuFooterVendor) webgpuFooterVendor.textContent = 'Querying WebGPU adapter...';
			if (webgpuSpecsGrid) {
				webgpuSpecsGrid.innerHTML = `
					<div class="webgpu-tile" style="grid-column: 1 / -1; padding: 1.25rem;">
						<div class="webgpu-tile-label">Probing WebGPU...</div>
						<div style="font-size: 0.88em; line-height: 1.6; color: rgb(var(--gray-dark)); margin-top: 0.35rem;">
							Requesting GPU adapter limits and supported shader features from <code>navigator.gpu</code>.
						</div>
					</div>
				`;
			}
			return;
		}
		if (webgpuInfoCache) {
			const adapterMode = webgpuInfoCache.isFallbackAdapter ? 'Software Fallback' : 'Native WebGPU';
			if (webgpuBadge) webgpuBadge.textContent = `${webgpuInfoCache.backend} ▪ ${webgpuInfoCache.isFallbackAdapter ? 'Fallback' : 'WebGPU'}`;
			if (webgpuFooterVendor) {
				webgpuFooterVendor.textContent = isFirefoxSpoofed
					? `${webgpuInfoCache.description} (Firefox Anti-Fingerprint Profile)`
					: webgpuInfoCache.description;
			}
			if (webgpuSpecsGrid) {
				webgpuSpecsGrid.innerHTML = `
					<div class="webgpu-tile">
						<div class="webgpu-tile-label">Backend Pipeline</div>
						<div class="webgpu-tile-val">${escapeHtml(webgpuInfoCache.backend)} <span class="webgpu-tile-sub">(${adapterMode})</span></div>
					</div>
					<div class="webgpu-tile">
						<div class="webgpu-tile-label">Compute Architecture</div>
						<div class="webgpu-tile-val">${escapeHtml(webgpuInfoCache.arch)}</div>
					</div>
					<div class="webgpu-tile">
						<div class="webgpu-tile-label">Max Workgroup Invocations</div>
						<div class="webgpu-tile-val mono">${webgpuInfoCache.maxWorkgroupInvocations} <span class="webgpu-tile-sub">threads</span></div>
					</div>
					<div class="webgpu-tile">
						<div class="webgpu-tile-label">Max Workgroup Size</div>
						<div class="webgpu-tile-val mono">${webgpuInfoCache.maxWorkgroupX} &times; ${webgpuInfoCache.maxWorkgroupY} &times; ${webgpuInfoCache.maxWorkgroupZ}</div>
					</div>
					<div class="webgpu-tile">
						<div class="webgpu-tile-label">Max Storage Buffer</div>
						<div class="webgpu-tile-val mono">${escapeHtml(webgpuInfoCache.maxStorageBuffer)}</div>
					</div>
					<div class="webgpu-tile">
						<div class="webgpu-tile-label">Max 2D Texture Dimension</div>
						<div class="webgpu-tile-val mono">${escapeHtml(webgpuInfoCache.maxTexture2D)}</div>
					</div>
					<div class="webgpu-tile">
						<div class="webgpu-tile-label">FP16 Math &amp; Timestamps</div>
						<div class="webgpu-tile-val">${webgpuInfoCache.features.hasF16 ? 'FP16' : 'FP32'} <span class="webgpu-tile-sub">▪ Timestamp: ${webgpuInfoCache.features.hasTimestamp ? 'Yes' : 'No'}</span></div>
					</div>
					<div class="webgpu-tile">
						<div class="webgpu-tile-label">Texture Compression</div>
						<div class="webgpu-tile-val">${webgpuInfoCache.features.hasBC ? 'BC <span class="webgpu-tile-sub">(Desktop)</span>' : webgpuInfoCache.features.hasASTC ? 'ASTC' : webgpuInfoCache.features.hasETC2 ? 'ETC2' : 'Standard'}</div>
					</div>
				`;
			}
		} else {
			if (webgpuBadge) webgpuBadge.textContent = 'WebGPU ▪ Fallback Status';
			if (webgpuFooterVendor) {
				webgpuFooterVendor.textContent = `${activeGpu} (WebGPU Disabled / Unsupported)`;
			}
			if (webgpuSpecsGrid) {
				webgpuSpecsGrid.innerHTML = `
					<div class="webgpu-tile" style="grid-column: 1 / -1; padding: 1.25rem;">
						<div class="webgpu-tile-label" style="color: #f97316; font-size: 0.9em; display: flex; align-items: center; gap: 0.5rem;">
							<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
							Native WebGPU API Unavailable
						</div>
						<div style="font-size: 0.88em; line-height: 1.6; color: rgb(var(--gray-dark)); margin-top: 0.5rem;">
							The modern <code>navigator.gpu</code> interface is unavailable or returned no compatible hardware adapter in this browser.
						</div>
						<div style="margin-top: 0.75rem; font-size: 0.84em; line-height: 1.55; color: rgb(var(--gray-dark));">
							<div>▪ <strong>Supported Browsers:</strong> Chrome 113+, Edge 113+, Safari 18+ (macOS/iOS), and Firefox Nightly (via <code>dom.webgpu.enabled</code>).</div>
							<div>▪ <strong>Active Renderer:</strong> ${escapeHtml(activeGpu)}</div>
							<div>▪ <strong>Site Architecture:</strong> Gracefully falling back to 2D Canvas and WebGL pipelines with zero disruption.</div>
						</div>
					</div>
				`;
			}
		}
	}

	function openWebgpuInspector() {
		renderWebgpuSpecs();
		if (webgpuModal) {
			webgpuModal.classList.remove('hidden');
			openModalFocus(webgpuModal, webgpuCloseBtn);
		}
		document.documentElement.style.overflow = 'hidden';
		pushModalHistory('webgpu-modal', closeWebgpuModal);
	}

	if (openWebgpuBtn) {
		openWebgpuBtn.classList.remove('hidden');
		openWebgpuBtn.disabled = false;
		openWebgpuBtn.classList.add('interactive');
		openWebgpuBtn.title = 'Click to inspect WebGPU compute limits & hardware architecture';
		openWebgpuBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			ensureGpuString();
			runHeavyTelemetryProbes();
			openWebgpuInspector();
		});
	}

	const itemGpu = document.getElementById('item-gpu');
	if (itemGpu) {
		itemGpu.classList.add('telemetry-item-clickable');
		itemGpu.title = 'Click to inspect WebGPU compute limits & hardware architecture';
		itemGpu.addEventListener('click', (e) => {
			if ((e.target as HTMLElement)?.closest('button')) return;
			ensureGpuString();
			runHeavyTelemetryProbes();
			openWebgpuInspector();
		});
	}

	async function probeWebGPU() {
		const activeGpu = ensureGpuString();
		const navGpu = (navigator as any).gpu;
		if (!navGpu) return;
		webgpuProbing = true;
		if (webgpuModal && !webgpuModal.classList.contains('hidden')) {
			renderWebgpuSpecs();
		}
		try {
			const adapter = await navGpu.requestAdapter();
			if (!adapter) return;

			const rawInfo = (adapter as any).info;
			let info: Record<string, any> = {};
			if (rawInfo && (rawInfo.vendor || rawInfo.architecture || rawInfo.device || rawInfo.description)) {
				info = { ...rawInfo };
			} else if (typeof adapter.requestAdapterInfo === 'function') {
				try {
					const req = await adapter.requestAdapterInfo();
					if (req) info = { ...(rawInfo || {}), ...req };
				} catch {}
			} else if (rawInfo) {
				info = { ...rawInfo };
			}

			const isFallbackAdapter = Boolean((adapter as any).isFallbackAdapter || info.isFallbackAdapter);
			const limits = adapter.limits;
			const features = adapter.features;
			const hasF16 = features.has('shader-f16');
			const hasBC = features.has('texture-compression-bc');
			const hasASTC = features.has('texture-compression-astc');
			const hasETC2 = features.has('texture-compression-etc2');
			const hasTimestamp = features.has('timestamp-query');

			const ua = navigator.userAgent;
			const isAppleOS =
				/Macintosh|Mac OS|iPhone|iPad|iPod/i.test(ua) ||
				(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
			const isWin = /Windows/i.test(ua);
			const backendName = isFallbackAdapter
				? 'Software Adapter'
				: isAppleOS
					? 'Metal'
					: isWin
						? 'Direct3D 12'
						: 'Vulkan';
			const displayVendor = info.description || info.device || activeGpu;

			webgpuInfoCache = {
				vendor: info.vendor || activeGpu.split(' ')[0] || 'Hardware Vendor',
				arch: info.architecture || (isFallbackAdapter ? 'CPU Software' : 'Compute ASIC'),
				description: displayVendor,
				backend: backendName,
				isFallbackAdapter,
				maxWorkgroupInvocations: limits.maxComputeWorkgroupInvocations || 1024,
				maxWorkgroupX: limits.maxComputeWorkgroupSizeX || 1024,
				maxWorkgroupY: limits.maxComputeWorkgroupSizeY || 1024,
				maxWorkgroupZ: limits.maxComputeWorkgroupSizeZ || 64,
				maxStorageBuffer: limits.maxStorageBufferBindingSize
					? formatByteSize(limits.maxStorageBufferBindingSize)
					: '128 MB',
				maxTexture2D: limits.maxTextureDimension2D
					? `${limits.maxTextureDimension2D} × ${limits.maxTextureDimension2D}`
					: '16384 × 16384',
				features: { hasF16, hasBC, hasASTC, hasETC2, hasTimestamp },
			};

			if (gpuEl) {
				gpuEl.textContent = activeGpu;
				gpuEl.title = isFirefoxSpoofed
					? `Hardware GPU: ${activeGpu} (Firefox Fingerprint Protection: modern GPUs are spoofed as a GTX 980). WebGPU backend: ${backendName}. Click to inspect compute limits.`
					: `Hardware GPU: ${activeGpu}. WebGPU backend: ${backendName}. Click to inspect compute limits.`;
			}
		} catch {
		} finally {
			webgpuProbing = false;
			if (webgpuModal && !webgpuModal.classList.contains('hidden')) {
				renderWebgpuSpecs();
			}
		}
	}

	// --- 2. OS Detection (lightweight UA pass initially; refined once GPU is lazily probed) ---
	applyOsHints('');

	// --- 3. CPU & 4. RAM ---
	if (cpuEl) {
		const cores = navigator.hardwareConcurrency;
		cpuEl.textContent = cores ? `${cores} Logical CPU Cores` : 'Multi-core Processor';
		cpuEl.title = 'Logical execution threads reported by navigator.hardwareConcurrency.';
	}

	if (ramEl) {
		const mem = (navigator as any).deviceMemory;
		if (mem) {
			ramEl.textContent = `${mem} GB RAM`;
			ramEl.title = 'Reported by navigator.deviceMemory (Chromium caps at 8 GB to mitigate browser fingerprinting).';
		} else {
			ramEl.textContent = '64-bit Architecture';
			ramEl.title = 'navigator.deviceMemory not supported by browser (omitted for privacy).';
		}
	}

	// --- 5. Display & Scaling ---
	let lastScreenWidth = window.screen.width;
	let lastScreenHeight = window.screen.height;
	let lastDPR = window.devicePixelRatio;
	let retestRefresh: (reset?: boolean) => void = () => {};
	let startInitialRefreshProbe: () => void = () => {};

	const updateDisplayMetrics = () => {
		if (!displayEl) return;
		let dprVal: number | null = null;
		if (window.devicePixelRatio) {
			const raw = window.devicePixelRatio;
			const snapped = STANDARD_SCALES.find((s) => Math.abs(raw - s) <= 0.025);
			dprVal = snapped ?? Number(raw.toFixed(2));
		}
		const dpr = dprVal ? ` @ ${dprVal}x scaling` : '';
		const depth = window.screen.colorDepth ? ` (${window.screen.colorDepth}-bit color)` : '';
		displayEl.textContent = `${window.screen.width} × ${window.screen.height}${dpr}${depth}`;
		displayEl.title = 'Logical CSS viewport dimensions (window.screen), devicePixelRatio scaling, and display colorDepth.';

		if (
			window.screen.width !== lastScreenWidth ||
			window.screen.height !== lastScreenHeight ||
			window.devicePixelRatio !== lastDPR
		) {
			lastScreenWidth = window.screen.width;
			lastScreenHeight = window.screen.height;
			lastDPR = window.devicePixelRatio;
			if (isSectionOpen(debugSection) && document.visibilityState === 'visible') {
				retestRefresh(true);
			}
		}
	};

	// --- 6. Panel Refresh & Gamut ---
	function getGamutAndHDR() {
		const isP3 = window.matchMedia('(color-gamut: p3)').matches;
		const isRec2020 = window.matchMedia('(color-gamut: rec2020)').matches;
		const isHDR = window.matchMedia('(dynamic-range: high)').matches;
		const isVideoHDR = window.matchMedia('(video-dynamic-range: high)').matches;
		const gamut = isRec2020 ? 'Rec.2020' : isP3 ? 'Display P3' : 'sRGB';
		const hdrTag = isHDR || isVideoHDR ? 'HDR' : 'SDR';
		return { gamut, hdrTag };
	}

	let isDebugIntersecting = false;
	if ('IntersectionObserver' in window) {
		const visObs = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					isDebugIntersecting = entry.isIntersecting;
				}
			},
			{ rootMargin: '200px' }
		);
		visObs.observe(debugSection);
	} else {
		isDebugIntersecting = true;
	}

	if (refreshEl) {
		let baselineHz = 0;
		let peakHz = 0;
		let isAdaptiveVRR = false;
		let isProbing = false;
		let refreshInitialized = false;
		let settledBurstCount = 0;
		const totalRateCounts: Record<number, number> = {};

		function resetRefreshState() {
			baselineHz = 0;
			peakHz = 0;
			isAdaptiveVRR = false;
			settledBurstCount = 0;
			for (const key of Object.keys(totalRateCounts)) {
				delete totalRateCounts[Number(key)];
			}
			rollingInteractionDeltas.length = 0;
		}

		function matchNearestStandardRate(deltaMs: number): number | null {
			const instHz = 1000 / deltaMs;
			let bestRate: number | null = null;
			let bestRelErr = Infinity;
			for (let i = 0; i < STANDARD_RATES.length; i++) {
				const std = STANDARD_RATES[i];
				const nominal = 1000 / std;
				const relErr = Math.abs(deltaMs - nominal) / nominal;
				if (relErr > 0.05) continue;
				const lowBound = i > 0 ? (STANDARD_RATES[i - 1] + std) / 2 : -Infinity;
				const highBound = i < STANDARD_RATES.length - 1 ? (std + STANDARD_RATES[i + 1]) / 2 : Infinity;
				if (instHz < lowBound || instHz > highBound) continue;
				if (relErr < bestRelErr) {
					bestRelErr = relErr;
					bestRate = std;
				}
			}
			return bestRate;
		}

		function updateDisplay() {
			if (!refreshEl) return;
			const displayHz = peakHz || baselineHz || 60;
			const vrrTag = isAdaptiveVRR ? ' (Adaptive VRR)' : '';
			const { gamut, hdrTag } = getGamutAndHDR();
			refreshEl.textContent = `${displayHz} Hz${vrrTag} ▪ ${gamut} ▪ ${hdrTag}`;
		}

		function processDeltas(deltas: number[]) {
			const valid = deltas.filter((d) => d >= 1.6 && d <= 45);
			if (valid.length < 4) return;
			settledBurstCount++;

			const bucketCounts: Record<number, number> = {};
			for (const std of STANDARD_RATES) bucketCounts[std] = 0;

			for (const d of valid) {
				const matched = matchNearestStandardRate(d);
				if (matched !== null) {
					bucketCounts[matched]++;
					totalRateCounts[matched] = (totalRateCounts[matched] || 0) + 1;
				}
			}

			const detectedRates: number[] = [];
			for (const std of STANDARD_RATES) {
				if (bucketCounts[std] >= 4) detectedRates.push(std);
			}

			if (detectedRates.length === 0) {
				const sorted = [...valid].sort((a, b) => a - b);
				const median = sorted[Math.floor(sorted.length / 2)];
				const snapped = matchNearestStandardRate(median);
				detectedRates.push(snapped ?? Math.round(1000 / median));
			}

			const maxRate = Math.max(...detectedRates);
			if (maxRate > peakHz) peakHz = maxRate;

			// Determine dominant rate across bursts rather than locking permanently on startup jitter
			let dominantRate = detectedRates[0] || 60;
			let dominantHits = -1;
			for (const [rateStr, hits] of Object.entries(totalRateCounts)) {
				if (hits > dominantHits) {
					dominantHits = hits;
					dominantRate = Number(rateStr);
				}
			}
			baselineHz = dominantRate || peakHz || 60;

			const hasIntraBurstVrr = detectedRates.length > 1 && detectedRates.some((r) => r > 60) && detectedRates.some((r) => r <= 60);
			const hasSettledSwitching = settledBurstCount > 1 && peakHz > baselineHz && baselineHz <= 60 && (totalRateCounts[60] || 0) >= 8;
			isAdaptiveVRR = hasIntraBurstVrr || hasSettledSwitching;

			updateDisplay();
		}

		function measureRefreshBurst(targetSamples = 40) {
			if (isProbing) return;
			isProbing = true;
			const frameTimes: number[] = [];
			let lastFrame = performance.now();
			let frames = 0;

			let probeCanvas: HTMLCanvasElement | null = null;
			let probeCtx: CanvasRenderingContext2D | null = null;
			try {
				probeCanvas = document.createElement('canvas');
				probeCanvas.width = 2;
				probeCanvas.height = 2;
				probeCanvas.style.cssText = 'position:fixed;top:-999px;left:-999px;opacity:0.001;pointer-events:none;';
				document.body.appendChild(probeCanvas);
				probeCtx = probeCanvas.getContext('2d');
			} catch {}

			function onFrame(now: number) {
				const delta = now - lastFrame;
				lastFrame = now;
				if (delta >= 1.6 && delta <= 50) frameTimes.push(delta);
				frames++;
				if (probeCtx) {
					probeCtx.fillStyle = frames % 2 === 0 ? '#fff' : '#000';
					probeCtx.fillRect(0, 0, 2, 2);
				}
				if (frames < targetSamples) {
					requestAnimationFrame(onFrame);
				} else {
					isProbing = false;
					try {
						probeCanvas?.remove();
					} catch {}
					const clean = frameTimes.length > 6 ? frameTimes.slice(3) : frameTimes;
					processDeltas(clean);
				}
			}
			requestAnimationFrame(onFrame);
		}

		function probeWorkerRefresh() {
			if (
				typeof Worker === 'undefined' ||
				typeof HTMLCanvasElement === 'undefined' ||
				!HTMLCanvasElement.prototype.transferControlToOffscreen
			) {
				return;
			}
			try {
				const workerCanvas = document.createElement('canvas');
				workerCanvas.width = 2;
				workerCanvas.height = 2;
				workerCanvas.style.cssText = 'position:fixed;top:-999px;left:-999px;opacity:0.001;pointer-events:none;';
				document.body.appendChild(workerCanvas);
				const offscreen = workerCanvas.transferControlToOffscreen();

				const workerBlob = new Blob(
					[
						`self.onmessage = function(e) {
							const canvas = e.data.canvas;
							const ctx = canvas.getContext('2d');
							let frames = 0;
							let last = performance.now();
							const deltas = [];
							function step(now) {
								const delta = now - last;
								last = now;
								if (delta >= 1.6 && delta <= 50) deltas.push(delta);
								if (ctx) {
									ctx.fillStyle = frames % 2 === 0 ? '#fff' : '#000';
									ctx.fillRect(0, 0, 2, 2);
								}
								if (++frames < 30) requestAnimationFrame(step);
								else self.postMessage(deltas);
							}
							requestAnimationFrame(step);
						};`,
					],
					{ type: 'application/javascript' }
				);

				const workerUrl = URL.createObjectURL(workerBlob);
				const worker = new Worker(workerUrl);

				let cleaned = false;
				let safetyTimer: ReturnType<typeof setTimeout> | null = null;
				const cleanup = () => {
					if (cleaned) return;
					cleaned = true;
					if (safetyTimer !== null) {
						clearTimeout(safetyTimer);
						safetyTimer = null;
					}
					try { worker.terminate(); } catch {}
					try { URL.revokeObjectURL(workerUrl); } catch {}
					try { workerCanvas.remove(); } catch {}
				};

				safetyTimer = setTimeout(cleanup, 4000);
				worker.onmessage = (e) => {
					if (Array.isArray(e.data) && e.data.length >= 8) {
						processDeltas(e.data.slice(2));
					}
					cleanup();
				};
				worker.onerror = cleanup;
				worker.postMessage({ canvas: offscreen }, [offscreen]);
			} catch {}
		}

		let activeSamplingUntil = 0;
		let interactionRafId: number | null = null;
		let lastInteractionTime = performance.now();
		const rollingInteractionDeltas: number[] = [];

		function triggerInteractionBoost(force = false) {
			if (!force && (!isSectionOpen(debugSection) || !isDebugIntersecting || document.visibilityState !== 'visible')) {
				return;
			}
			activeSamplingUntil = performance.now() + 1500;
			if (interactionRafId !== null) return;
			lastInteractionTime = performance.now();

			function interactionLoop(now: number) {
				if (!isSectionOpen(debugSection) || document.visibilityState !== 'visible') {
					interactionRafId = null;
					return;
				}
				const delta = now - lastInteractionTime;
				lastInteractionTime = now;
				if (delta >= 1.6 && delta <= 50) {
					rollingInteractionDeltas.push(delta);
					if (rollingInteractionDeltas.length > 50) rollingInteractionDeltas.shift();
					if (rollingInteractionDeltas.length >= 6 && rollingInteractionDeltas.length % 6 === 0) {
						processDeltas(rollingInteractionDeltas);
					}
				}
				if (performance.now() < activeSamplingUntil) {
					interactionRafId = requestAnimationFrame(interactionLoop);
				} else {
					if (rollingInteractionDeltas.length >= 4) processDeltas(rollingInteractionDeltas);
					interactionRafId = null;
				}
			}
			interactionRafId = requestAnimationFrame(interactionLoop);
		}

		window.addEventListener('touchstart', () => triggerInteractionBoost(false), { passive: true });
		window.addEventListener('touchmove', () => triggerInteractionBoost(false), { passive: true });

		retestRefresh = (reset = false) => {
			if (reset) resetRefreshState();
			refreshInitialized = true;
			measureRefreshBurst(45);
			probeWorkerRefresh();
			triggerInteractionBoost(true);
		};

		let waitingForVisibleProbe = false;
		startInitialRefreshProbe = () => {
			if (refreshInitialized) return;
			if (!isSectionOpen(debugSection)) return;
			if (document.visibilityState !== 'visible') {
				if (waitingForVisibleProbe) return;
				waitingForVisibleProbe = true;
				const onVisible = () => {
					if (document.visibilityState === 'visible') {
						waitingForVisibleProbe = false;
						document.removeEventListener('visibilitychange', onVisible);
						startInitialRefreshProbe();
					}
				};
				document.addEventListener('visibilitychange', onVisible);
				return;
			}
			refreshInitialized = true;
			measureRefreshBurst(40);
			probeWorkerRefresh();
		};

		document.addEventListener('fullscreenchange', () => {
			if (isSectionOpen(debugSection) && isDebugIntersecting && document.visibilityState === 'visible') {
				retestRefresh(true);
			}
		});

		const refreshTip =
			'Refresh rate measured via requestAnimationFrame VSYNC timing; gamut & HDR evaluated via CSS media queries. Note: Safari limits WebKit rAF to 60 Hz on ProMotion displays unless "Prefer Page Rendering Updates near 60fps" is disabled. Click to re-probe.';
		refreshEl.style.cursor = 'pointer';
		refreshEl.classList.add('loc-clickable');
		refreshEl.title = refreshTip;

		const itemRefresh = document.getElementById('item-refresh');
		if (itemRefresh) {
			itemRefresh.classList.add('telemetry-item-clickable');
			itemRefresh.setAttribute('role', 'button');
			itemRefresh.setAttribute('tabindex', '0');
			itemRefresh.title = refreshTip;
			itemRefresh.addEventListener('click', () => retestRefresh(true));
			itemRefresh.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					retestRefresh(true);
				}
			});
		}
	}

	updateDisplayMetrics();

	let dprMediaQuery: MediaQueryList | null = null;
	const onDprChange = () => {
		updateDisplayMetrics();
		watchDprChange();
	};
	const watchDprChange = () => {
		if (dprMediaQuery) {
			try { dprMediaQuery.removeEventListener('change', onDprChange); } catch {}
		}
		if (typeof window.matchMedia === 'function') {
			dprMediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
			dprMediaQuery?.addEventListener?.('change', onDprChange, { once: true });
		}
	};
	watchDprChange();

	// --- 7. Screen Orientation ---
	const updateOrient = () => {
		if (!orientEl) return;
		if (screen.orientation) {
			const angle = screen.orientation.angle || 0;
			const rawType = screen.orientation.type || '';
			const isPortraitCurrent = rawType.startsWith('portrait') || window.innerHeight > window.innerWidth;
			const currentMode = isPortraitCurrent ? 'Portrait' : 'Landscape';
			let label = '';
			if (angle === 0) label = `${currentMode} (0° Native)`;
			else if (angle === 180) label = `Inverted ${currentMode} (180°)`;
			else label = `${currentMode} (${angle}° Rotated)`;
			orientEl.textContent = label;
			orientEl.title = 'Reported by Screen Orientation API (screen.orientation.type & angle).';
		} else {
			const mode = window.innerWidth >= window.innerHeight ? 'Landscape' : 'Portrait';
			orientEl.textContent = `${mode} (Viewport)`;
			orientEl.title = 'Orientation inferred from viewport aspect ratio (window.innerWidth vs innerHeight).';
		}
	};
	updateOrient();
	screen.orientation?.addEventListener?.('change', () => {
		updateOrient();
		updateDisplayMetrics();
	});

	let resizeDebounceTimer: number | null = null;
	window.addEventListener(
		'resize',
		() => {
			updateOrient();
			if (resizeDebounceTimer !== null) window.clearTimeout(resizeDebounceTimer);
			resizeDebounceTimer = window.setTimeout(() => {
				resizeDebounceTimer = null;
				updateDisplayMetrics();
			}, 250);
		},
		{ passive: true }
	);

	// --- 8. Touch Digitizer ---
	if (touchEl) {
		const points = navigator.maxTouchPoints || 0;
		if (points > 0) {
			touchEl.textContent = `${points}-Point Multitouch`;
			touchEl.title = 'Maximum simultaneous touch contact points reported by navigator.maxTouchPoints.';
		} else {
			touchEl.textContent = 'Precision Mouse (No Touch)';
			touchEl.title = 'No touch contact points reported (navigator.maxTouchPoints = 0).';
		}
	}

	// --- 9. DAC Pipeline ---
	function probeDAC() {
		if (!audioEl) return;
		try {
			const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
			if (!AudioCtx) {
				audioEl.textContent = 'Hardware Audio Output';
				audioEl.title = 'Web Audio API not supported by browser.';
				return;
			}
			const actx = new AudioCtx();
			const hasBaseLat = typeof actx.baseLatency === 'number' && Number.isFinite(actx.baseLatency) && actx.baseLatency > 0;
			const baseLatText = hasBaseLat ? `${(actx.baseLatency * 1000).toFixed(1)} ms buffer` : 'Buffer: N/A';
			const rateKhzRaw = actx.sampleRate / 1000;
			const rateKhz = Number.isInteger(rateKhzRaw) ? String(rateKhzRaw) : rateKhzRaw.toFixed(1).replace(/\.0$/, '');
			const ch = actx.destination.maxChannelCount || 2;
			const chLabel = ch === 1 ? '1ch Mono' : ch === 2 ? '2ch Stereo' : `${ch}ch Surround`;
			audioEl.textContent = `${baseLatText} ▪ ${rateKhz} kHz ▪ ${chLabel}`;
			audioEl.title = hasBaseLat
				? `Web Audio API output: ${actx.sampleRate} Hz sample rate, ${chLabel}, and ${(actx.baseLatency * 1000).toFixed(1)} ms Web Audio buffer latency (baseLatency).`
				: `Web Audio API output: ${actx.sampleRate} Hz sample rate, ${chLabel}. Web Audio buffer latency (baseLatency) is not reported by this browser.`;
			actx.close?.().catch(() => {});
		} catch {
			audioEl.textContent = 'Hardware Audio Output';
			audioEl.title = 'AudioContext blocked until user interaction.';
		}
	}

	// --- 10. Hardware Video Decoder ---
	async function probeCodecs() {
		if (!codecsEl) return;
		const candidates = [
			{
				name: 'AV1',
				wcCodecs: ['av01.0.08M.08', 'av01.0.05M.08', 'av01.0.08M.10'],
				configs: [
					{ type: 'file', video: { contentType: 'video/mp4; codecs="av01.0.08M.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'file', video: { contentType: 'video/webm; codecs="av01.0.08M.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'file', video: { contentType: 'video/mp4; codecs="av01.0.08M.10"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
				],
			},
			{
				name: 'HEVC',
				wcCodecs: ['hvc1.1.6.L120.B0', 'hvc1.1.6.L93.B0'],
				configs: [
					{ type: 'file', video: { contentType: 'video/mp4; codecs="hvc1.1.6.L93.B0"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'file', video: { contentType: 'video/mp4; codecs="hev1.1.6.L93.B0"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'media-source', video: { contentType: 'video/mp4; codecs="hvc1.1.6.L120.90"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'media-source', video: { contentType: 'video/mp4; codecs="hev1.1.6.L120.90"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
				],
			},
			{
				name: 'VP9',
				wcCodecs: ['vp09.00.40.08', 'vp09.00.10.08'],
				configs: [
					{ type: 'file', video: { contentType: 'video/webm; codecs="vp09.00.40.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'file', video: { contentType: 'video/webm; codecs="vp09.00.10.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'file', video: { contentType: 'video/mp4; codecs="vp09.00.40.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
				],
			},
			{
				name: 'H.264',
				wcCodecs: ['avc1.640028'],
				configs: [
					{ type: 'file', video: { contentType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
				],
			},
		];

		const probeResults = await Promise.all(
			candidates.map(async (c) => {
				let isHw = false;
				let isUnconfirmed = false;
				let hasExplicitSwOnly = false;

				if (navigator.mediaCapabilities?.decodingInfo) {
					for (const cfg of c.configs) {
						try {
							const res = await navigator.mediaCapabilities.decodingInfo(cfg as any);
							if (res.supported) {
								if (res.powerEfficient) {
									isHw = true;
									hasExplicitSwOnly = false;
									break;
								} else {
									hasExplicitSwOnly = true;
								}
							}
						} catch {}
					}
				}

				if (!isHw && !hasExplicitSwOnly && typeof VideoDecoder !== 'undefined' && typeof VideoDecoder.isConfigSupported === 'function') {
					for (const codec of c.wcCodecs) {
						try {
							const wcRes = await VideoDecoder.isConfigSupported({
								codec,
								codedWidth: 1920,
								codedHeight: 1080,
								hardwareAcceleration: 'prefer-hardware',
							});
							if (wcRes?.supported === true) {
								isUnconfirmed = true;
								break;
							}
						} catch {}
					}
				}

				return { name: c.name, isHw: isHw && !hasExplicitSwOnly, isUnconfirmed };
			})
		);
		const hwSupported = probeResults.filter((r) => r.isHw).map((r) => r.name);
		const unconfirmedSupported = probeResults.filter((r) => !r.isHw && r.isUnconfirmed).map((r) => r.name);

		if (hwSupported.length > 0 && unconfirmedSupported.length === 0) {
			codecsEl.textContent = hwSupported.join(' ▪ ');
			codecsEl.title = 'Hardware-accelerated video decoding confirmed via MediaCapabilities (powerEfficient: true).';
		} else if (hwSupported.length > 0) {
			codecsEl.textContent = `${hwSupported.join(' ▪ ')} ▪ ${unconfirmedSupported.join(' / ')} (HW unconfirmed)`;
			codecsEl.title = 'Confirmed hardware decoding via MediaCapabilities (powerEfficient: true); other listed codecs reported supported by WebCodecs prefer-hardware without hardware confirmation.';
		} else if (unconfirmedSupported.length > 0) {
			codecsEl.textContent = `${unconfirmedSupported.join(' ▪ ')} - Supported (HW unconfirmed)`;
			codecsEl.title = 'WebCodecs prefer-hardware reported support, but MediaCapabilities did not confirm power-efficient hardware decoding.';
		} else {
			codecsEl.textContent = 'Software / CPU Decoding';
			codecsEl.title = 'No hardware video decoders confirmed; media decoded via software/CPU.';
		}
	}

	// --- 11. Hardware Video Encoder ---
	async function probeEncoder() {
		if (!encoderEl) return;
		const encCandidates: Array<{
			name: string;
			key: string;
			codecs: string[];
			mcConfigs: Array<MediaEncodingProbeConfig & { type: 'record' }>;
		}> = [
			{
				name: 'AV1',
				key: 'av1',
				codecs: ['av01.0.08M.08', 'av01.0.05M.08', 'av01.0.08M.10'],
				mcConfigs: [
					{ type: 'record', video: { contentType: 'video/mp4; codecs="av01.0.08M.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'record', video: { contentType: 'video/webm; codecs="av01.0.08M.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
				],
			},
			{
				name: 'HEVC',
				key: 'hevc',
				codecs: ['hvc1.1.6.L93.B0', 'hev1.1.6.L93.B0', 'hvc1.1.6.L120.B0'],
				mcConfigs: [
					{ type: 'record', video: { contentType: 'video/mp4; codecs="hvc1.1.6.L93.B0"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'record', video: { contentType: 'video/mp4; codecs="hev1.1.6.L93.B0"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
				],
			},
			{
				name: 'VP9',
				key: 'vp9',
				codecs: ['vp09.00.40.08', 'vp09.00.10.08'],
				mcConfigs: [
					{ type: 'record', video: { contentType: 'video/webm; codecs="vp09.00.40.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'record', video: { contentType: 'video/mp4; codecs="vp09.00.40.08"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
				],
			},
			{
				name: 'H.264',
				key: 'avc',
				codecs: ['avc1.64002a', 'avc1.4d002a', 'avc1.640028', 'avc1.42001f'],
				mcConfigs: [
					{ type: 'record', video: { contentType: 'video/mp4; codecs="avc1.64002a"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'record', video: { contentType: 'video/mp4; codecs="avc1.4d002a"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'record', video: { contentType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
					{ type: 'record', video: { contentType: 'video/mp4; codecs="avc1.42001f"', width: 1920, height: 1080, bitrate: 5000000, framerate: 60 } },
				],
			},
		];

		const encResults = await Promise.all(
			encCandidates.map(async (c) => {
				const webrtcConfigs = buildWebrtcEncoderContentTypes(c.key).map((contentType) => ({
					type: 'webrtc' as const,
					video: { contentType, width: 1920, height: 1080, bitrate: 5000000, framerate: 60 },
				}));
				const mcPower = await probeMcEncoderPower(
					navigator.mediaCapabilities,
					webrtcConfigs,
					c.mcConfigs
				);
				const isHw = mcPower === true;
				const hasMcSwOnly = mcPower === false;
				let isUnconfirmed = false;

				if (!isHw && !hasMcSwOnly && typeof VideoEncoder !== 'undefined' && typeof VideoEncoder.isConfigSupported === 'function') {
					for (const codec of c.codecs) {
						try {
							const res = await VideoEncoder.isConfigSupported({
								codec,
								width: 1920,
								height: 1080,
								bitrate: 5000000,
								framerate: 60,
								hardwareAcceleration: 'prefer-hardware',
							});
							if (res?.supported === true) {
								isUnconfirmed = true;
								break;
							}
						} catch {}
					}
				}

				return { name: c.name, isHw, isUnconfirmed };
			})
		);
		const hwSupported = encResults.filter((r) => r.isHw).map((r) => r.name);
		const unconfirmedSupported = encResults.filter((r) => !r.isHw && r.isUnconfirmed).map((r) => r.name);

		if (hwSupported.length > 0 && unconfirmedSupported.length === 0) {
			encoderEl.textContent = hwSupported.join(' ▪ ');
			encoderEl.title = 'Hardware-accelerated video encoding confirmed via MediaCapabilities (powerEfficient: true).';
		} else if (hwSupported.length > 0) {
			encoderEl.textContent = `${hwSupported.join(' ▪ ')} ▪ ${unconfirmedSupported.join(' / ')} (HW unconfirmed)`;
			encoderEl.title = 'Confirmed hardware encoding via MediaCapabilities (powerEfficient: true); other listed codecs reported supported by WebCodecs prefer-hardware without hardware confirmation.';
		} else if (unconfirmedSupported.length > 0) {
			encoderEl.textContent = `${unconfirmedSupported.join(' ▪ ')} - Supported (HW unconfirmed)`;
			encoderEl.title = 'WebCodecs prefer-hardware reported support, but MediaCapabilities did not confirm power-efficient hardware encoding.';
		} else {
			encoderEl.textContent = 'Software / CPU Encoding';
			encoderEl.title = 'No hardware video encoders confirmed; media encoded via software/CPU.';
		}
	}

	// --- 12. Hardware DRM Key System (EME) ---
	async function probeDRM() {
		if (!drmEl) return;
		if (!navigator.requestMediaKeySystemAccess) {
			drmEl.textContent = 'Not Supported';
			drmEl.title = 'Encrypted Media Extensions (EME) API not supported by browser.';
			return;
		}
		const drmCandidates = [
			{
				id: 'com.widevine.alpha',
				name: 'Widevine',
				config: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"', robustness: 'SW_SECURE_CRYPTO' }] }],
				hwConfig: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"', robustness: 'HW_SECURE_ALL' }] }],
			},
			{
				id: 'com.microsoft.playready.recommendation',
				name: 'PlayReady',
				config: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }],
			},
			{
				id: 'com.microsoft.playready',
				name: 'PlayReady',
				config: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }],
			},
			{
				id: 'com.apple.fps',
				name: 'FairPlay',
				config: [{ initDataTypes: ['cenc', 'sinf', 'skd'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }],
			},
			{
				id: 'com.apple.fps.1_0',
				name: 'FairPlay',
				config: [{ initDataTypes: ['cenc', 'sinf', 'skd'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }],
			},
		];

		const rawDrmResults = await Promise.all(
			drmCandidates.map(async (item) => {
				if (item.id === 'com.widevine.alpha' && item.hwConfig) {
					try {
						await navigator.requestMediaKeySystemAccess(item.id, item.hwConfig as any);
						return 'Widevine L1 (Hardware)';
					} catch {
						try {
							await navigator.requestMediaKeySystemAccess(item.id, item.config as any);
							return 'Widevine L3 (Software CDM)';
						} catch {
							return null;
						}
					}
				}
				try {
					await navigator.requestMediaKeySystemAccess(item.id, item.config as any);
					return item.name;
				} catch {
					return null;
				}
			})
		);

		const found: string[] = [];
		for (const label of rawDrmResults) {
			if (!label) continue;
			if (label.includes('PlayReady') && found.some((f) => f.includes('PlayReady'))) continue;
			if (label.includes('FairPlay') && found.some((f) => f.includes('FairPlay'))) continue;
			found.push(label);
		}

		if (found.length > 0) {
			drmEl.textContent = found.join(' ▪ ');
			drmEl.title = 'Probed via Encrypted Media Extensions (navigator.requestMediaKeySystemAccess) for hardware & software CDM support. Click to re-probe.';
		} else {
			drmEl.textContent = 'Standard / Open Media';
			drmEl.title = 'No Content Decryption Modules (CDM) supported or allowed by browser. Click to re-probe.';
		}
	}

	if (drmEl) {
		drmEl.classList.add('loc-clickable');
		const triggerDrmReprobe = () => {
			drmEl.textContent = 'Probing CDM modules...';
			probeDRM();
		};
		const itemDrm = document.getElementById('item-drm');
		if (itemDrm) {
			itemDrm.classList.add('telemetry-item-clickable');
			itemDrm.setAttribute('role', 'button');
			itemDrm.setAttribute('tabindex', '0');
			itemDrm.title = 'Probed via Encrypted Media Extensions (EME). Click to re-probe.';
			itemDrm.addEventListener('click', triggerDrmReprobe);
			itemDrm.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					triggerDrmReprobe();
				}
			});
		}
	}

	// --- 13. Cloudflare Edge & Dual-Stack IP ---
	async function probeVisitorInfo(): Promise<boolean> {
		const itemLocation = document.getElementById('item-location');
		const openEdgeMapBtn = document.getElementById('open-edge-map-btn') as HTMLButtonElement | null;
		const itemEdge = document.getElementById('item-edge');
		const resetMapControls = () => {
			if (openMapBtn) {
				openMapBtn.disabled = true;
				openMapBtn.classList.remove('interactive');
				openMapBtn.onclick = null;
				openMapBtn.title = 'Location detected via edge headers';
			}
			if (itemLocation) {
				itemLocation.classList.remove('telemetry-item-clickable');
				itemLocation.onclick = null;
			}
			if (openEdgeMapBtn) {
				openEdgeMapBtn.disabled = true;
				openEdgeMapBtn.classList.remove('interactive');
				openEdgeMapBtn.onclick = null;
			}
			if (itemEdge) {
				itemEdge.classList.remove('telemetry-item-clickable');
				itemEdge.onclick = null;
			}
		};

		try {
			currentIpv4 = '';
			currentIpv6 = '';
			const data = await getVisitorInfoCached();
			if (!data) throw new Error('Edge endpoint responded with non-200');
			const edgeIp = (data.ip || '').trim();
			if (edgeIp.includes(':')) currentIpv6 = edgeIp;
			else if (edgeIp) currentIpv4 = edgeIp;
			renderIpDisplay();

			const extraIpProbes: Promise<void>[] = [];
			if (!currentIpv4 || currentIpv4.includes('Localhost')) {
				extraIpProbes.push(
					fetchTextWithTimeout('https://ipv4.icanhazip.com', 3000)
						.then((t) => {
							const ip = t.trim();
							if (ip && !ip.includes(':')) {
								currentIpv4 = ip;
								renderIpDisplay();
							}
						})
						.catch(() => {
							if (!currentIpv4) {
								currentIpv4 = 'Unavailable';
								renderIpDisplay();
							}
						})
				);
			}

			if (!currentIpv6) {
				extraIpProbes.push(
					fetchTextWithTimeout('https://ipv6.icanhazip.com', 3000)
						.then((t) => {
							const ip = t.trim();
							currentIpv6 = ip && ip.includes(':') ? ip : 'none';
							renderIpDisplay();
						})
						.catch(() => {
							currentIpv6 = 'none';
							renderIpDisplay();
						})
				);
			}

			const locParts = [data.city, data.region, data.country].filter(Boolean);
			const locString = locParts.length > 0 ? locParts.join(', ') : 'Location unavailable';
			if (locEl) {
				locEl.textContent = locString;
				locEl.title = 'Approximate geolocation resolved from Cloudflare edge IP headers (no device GPS accessed).';
			}

			const lat = parseFloat(String(data.latitude ?? ''));
			const lon = parseFloat(String(data.longitude ?? ''));
			const hasValidCoords = Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0);

			if (hasValidCoords) {
				prewarmMapDns();
				if (openMapBtn) {
					openMapBtn.disabled = false;
					openMapBtn.classList.add('interactive');
					openMapBtn.title = `View ${locString} on interactive OpenStreetMap`;
					openMapBtn.onclick = (e) => {
						e.stopPropagation();
						openMapApplet({ lat, lon, locName: locString });
					};
				}
				if (itemLocation) {
					itemLocation.classList.add('telemetry-item-clickable');
					itemLocation.title = `View ${locString} on interactive OpenStreetMap`;
					itemLocation.onclick = (e) => {
						if ((e.target as HTMLElement)?.closest('button')) return;
						openMapApplet({ lat, lon, locName: locString });
					};
				}
			} else {
				resetMapControls();
			}

			if (edgeEl) {
				const coloCode = (data.coloCode || (data.colo ? data.colo.split(' ')[0] : '')).toUpperCase();
				const coloCity = coloCode && COLO_NAMES[coloCode];
				const edgeLabel = coloCity ? `${coloCode} (${coloCity})` : data.colo || 'Cloudflare Anycast Edge';
				edgeEl.textContent = edgeLabel;
				edgeEl.title = 'Nearest Cloudflare Anycast point of presence (PoP) terminating the TLS connection (IATA airport code).';

				const edgeCoords = coloCode ? COLO_COORDS[coloCode] : undefined;
				if (openEdgeMapBtn && edgeCoords && hasValidCoords) {
					prewarmMapDns();
					const openEdgeHandler = (e: Event) => {
						e.stopPropagation();
						openMapApplet({
							lat,
							lon,
							locName: [data.city, data.region].filter(Boolean).join(', ') || data.location || 'Current Location',
							edgeLat: edgeCoords[0],
							edgeLon: edgeCoords[1],
							edgeName: edgeLabel,
						});
					};
					openEdgeMapBtn.disabled = false;
					openEdgeMapBtn.classList.add('interactive');
					openEdgeMapBtn.onclick = openEdgeHandler;
					if (itemEdge) {
						itemEdge.classList.add('telemetry-item-clickable');
						itemEdge.title = `View ${edgeLabel} route on interactive OpenStreetMap`;
						itemEdge.onclick = openEdgeHandler;
					}
				} else {
					if (openEdgeMapBtn) {
						openEdgeMapBtn.disabled = true;
						openEdgeMapBtn.classList.remove('interactive');
						openEdgeMapBtn.onclick = null;
					}
					if (itemEdge) {
						itemEdge.classList.remove('telemetry-item-clickable');
						itemEdge.onclick = null;
					}
				}
			}

			if (ispEl) {
				const asn = data.asn ? `AS${data.asn}` : '';
				const isp = data.isp ? `${data.isp}` : 'Broadband Provider';
				ispEl.textContent = asn ? `${isp} (${asn})` : isp;
				ispEl.title = 'Autonomous System Number (ASN) and network operator resolved from BGP routing metadata.';
			}

			if (extraIpProbes.length > 0) {
				await Promise.race([
					Promise.allSettled(extraIpProbes),
					new Promise<void>((resolve) => window.setTimeout(resolve, 1200)),
				]);
			}
			if (retryVisitorBtn) {
				retryVisitorBtn.classList.add('hidden');
				retryVisitorBtn.disabled = false;
			}
			return true;
		} catch {
			currentIpv4 = 'Unavailable';
			currentIpv6 = 'unavailable';
			renderIpDisplay();
			resetMapControls();
			if (locEl) locEl.textContent = 'Unavailable';
			if (edgeEl) edgeEl.textContent = 'Edge unreachable';
			if (ispEl) ispEl.textContent = 'Unavailable';
			if (retryVisitorBtn) {
				retryVisitorBtn.classList.remove('hidden');
				retryVisitorBtn.disabled = false;
			}
			return false;
		}
	}

	if (retryVisitorBtn) {
		retryVisitorBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			retryVisitorBtn.disabled = true;
			if (edgeEl) edgeEl.textContent = 'Retrying...';
			void runHeavyTelemetryProbes();
		});
	}

	let heavyProbesPromise: Promise<void> | null = null;
	let staticProbesDone = false;
	let visitorProbeOk = false;
	function runHeavyTelemetryProbes(): Promise<void> {
		startInitialRefreshProbe();
		if (!heavyProbesPromise) {
			const tasks: Promise<unknown>[] = [];
			if (!staticProbesDone) {
				staticProbesDone = true;
				ensureGpuString();
				tasks.push(
					probeWebGPU(),
					Promise.resolve(probeDAC()),
					probeCodecs(),
					probeEncoder(),
					probeDRM()
				);
			}
			if (!visitorProbeOk) {
				tasks.push(
					probeVisitorInfo().then((ok) => {
						visitorProbeOk = ok;
					})
				);
			}
			heavyProbesPromise = Promise.allSettled(tasks).then(() => {
				if (!visitorProbeOk) {
					heavyProbesPromise = null;
				}
			});
		}
		return heavyProbesPromise;
	}
	heavyProbesStarter = runHeavyTelemetryProbes;

	if ('IntersectionObserver' in window) {
		const debugObserver = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						debugObserver.disconnect();
						runHeavyTelemetryProbes();
						break;
					}
				}
			},
			{ rootMargin: '400px' }
		);
		debugObserver.observe(debugSection);
	} else {
		runHeavyTelemetryProbes();
	}

	debugSection.addEventListener('section-toggle', (e: any) => {
		if (e?.detail?.open) runHeavyTelemetryProbes();
	});

	if (window.location.hash === '#debug') {
		runHeavyTelemetryProbes();
	}
}
