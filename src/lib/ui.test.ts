import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeEvent {
	type: string;
	defaultPrevented = false;
	detail?: unknown;
	target: unknown = null;
	propertyName?: string;
	constructor(type: string, init?: { detail?: unknown; propertyName?: string }) {
		this.type = type;
		this.detail = init?.detail;
		this.propertyName = init?.propertyName;
	}
	preventDefault() {
		this.defaultPrevented = true;
	}
}

class FakeClassList {
	private set = new Set<string>();
	values() {
		return this.set.values();
	}
	replaceAll(cls: string) {
		this.set.clear();
		for (const part of cls.split(/\s+/)) {
			if (part) this.set.add(part);
		}
	}
	add(...names: string[]) {
		for (const n of names) this.set.add(n);
	}
	remove(...names: string[]) {
		for (const n of names) this.set.delete(n);
	}
	contains(name: string) {
		return this.set.has(name);
	}
	toggle(name: string, force?: boolean) {
		if (force === undefined) {
			if (this.set.has(name)) {
				this.set.delete(name);
				return false;
			}
			this.set.add(name);
			return true;
		}
		if (force) this.set.add(name);
		else this.set.delete(name);
		return force;
	}
}

class FakeElement {
	tagName: string;
	id = '';
	attrs = new Map<string, string>();
	dataset: Record<string, string> = {};
	classList = new FakeClassList();
	children: FakeElement[] = [];
	parentElement: FakeElement | null = null;
	hidden = false;
	inert = false;
	open = false;
	isConnected = true;
	listeners = new Map<string, Array<(e: any) => void>>();
	focusCalls: Array<unknown> = [];
	offsetHeight = 100;
	clientRectsCount = 1;
	queryMap = new Map<string, FakeElement | FakeElement[] | null>();
	closestMap = new Map<string, FakeElement | null>();

	constructor(tagName = 'div') {
		this.tagName = tagName.toUpperCase();
	}

	get firstElementChild() {
		return this.children[0] ?? null;
	}
	get firstChild() {
		return this.children[0] ?? null;
	}
	get className() {
		return [...this.classList.values()].join(' ');
	}
	set className(val: string) {
		this.classList.replaceAll(val);
	}
	appendChild(child: FakeElement) {
		const prevParent = child.parentElement;
		if (prevParent) {
			const idx = prevParent.children.indexOf(child);
			if (idx >= 0) prevParent.children.splice(idx, 1);
		}
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	setAttribute(name: string, value: string) {
		this.attrs.set(name, value);
		if (name === 'id') this.id = value;
	}
	getAttribute(name: string) {
		return this.attrs.get(name) ?? null;
	}
	removeAttribute(name: string) {
		this.attrs.delete(name);
	}
	hasAttribute(name: string) {
		return this.attrs.has(name);
	}
	addEventListener(type: string, fn: (e: any) => void) {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, fn: (e: any) => void) {
		const list = this.listeners.get(type);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	}
	dispatchEvent(ev: FakeEvent) {
		if (!ev.target) ev.target = this;
		const list = this.listeners.get(ev.type) ?? [];
		for (const fn of [...list]) fn(ev);
		return !ev.defaultPrevented;
	}
	querySelector(sel: string): FakeElement | null {
		const v = this.queryMap.get(sel);
		return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
	}
	querySelectorAll(sel: string): FakeElement[] {
		const v = this.queryMap.get(sel);
		if (!v) return [];
		return Array.isArray(v) ? v : [v];
	}
	closest(sel: string): FakeElement | null {
		if (this.closestMap.has(sel)) return this.closestMap.get(sel) ?? null;
		let cur: FakeElement | null = this;
		while (cur) {
			if (sel.includes('.hidden') && cur.classList.contains('hidden')) return cur;
			if (sel.includes('[inert]') && cur.hasAttribute('inert')) return cur;
			if (sel.includes('[aria-hidden="true"]') && cur.getAttribute('aria-hidden') === 'true') return cur;
			cur = cur.parentElement;
		}
		return null;
	}
	contains(other: FakeElement | null): boolean {
		let cur = other;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentElement;
		}
		return false;
	}
	getClientRects() {
		return this.clientRectsCount > 0 ? [{ width: 10, height: 10 }] : [];
	}
	focus(opts?: unknown) {
		this.focusCalls.push(opts);
		activeElementRef = this;
	}
}

class FakeDetailsElement extends FakeElement {
	constructor() {
		super('details');
	}
}

let activeElementRef: FakeElement | null = null;
let docListeners = new Map<string, Array<(e: any) => void>>();
let byId = new Map<string, FakeElement>();
let queryAllMap = new Map<string, FakeElement[]>();
let queryOneMap = new Map<string, FakeElement | null>();
let docRoot: FakeElement;
let reducedMotion = false;
let rafQueue: Array<() => void> = [];
let fullscreenEl: FakeElement | null = null;
let fullscreenEnabled: boolean | undefined = true;
let docFullscreenOverrides: Record<string, unknown> = {};

function flushRaf() {
	const batch = rafQueue.splice(0, rafQueue.length);
	for (const fn of batch) fn();
}

function makeFakeDocument() {
	return {
		documentElement: docRoot,
		get activeElement() {
			return activeElementRef;
		},
		get fullscreenElement() {
			return fullscreenEl;
		},
		get fullscreenEnabled() {
			return fullscreenEnabled;
		},
		getElementById(id: string) {
			return byId.get(id) ?? null;
		},
		createElement(tag: string) {
			return new FakeElement(tag);
		},
		querySelector(sel: string) {
			return queryOneMap.get(sel) ?? null;
		},
		querySelectorAll(sel: string) {
			return queryAllMap.get(sel) ?? [];
		},
		addEventListener(type: string, fn: (e: any) => void) {
			const list = docListeners.get(type) ?? [];
			list.push(fn);
			docListeners.set(type, list);
		},
		exitFullscreen: vi.fn(async () => {
			fullscreenEl = null;
		}),
		...docFullscreenOverrides,
	};
}

function dispatchDocKeydown(key: string, shiftKey = false, defaultPrevented = false) {
	const ev = {
		key,
		shiftKey,
		defaultPrevented,
		preventDefault() {
			this.defaultPrevented = true;
		},
	};
	for (const fn of docListeners.get('keydown') ?? []) fn(ev);
	return ev;
}

describe('ui helpers', () => {
	const origDoc = (globalThis as any).document;
	const origWin = (globalThis as any).window;
	const origHtmlEl = (globalThis as any).HTMLElement;
	const origDetails = (globalThis as any).HTMLDetailsElement;
	const origCustomEvent = (globalThis as any).CustomEvent;
	const origRaf = globalThis.requestAnimationFrame;

	beforeEach(() => {
		vi.resetModules();
		vi.useFakeTimers();
		docRoot = new FakeElement('html');
		activeElementRef = null;
		docListeners = new Map();
		byId = new Map();
		queryAllMap = new Map();
		queryOneMap = new Map();
		reducedMotion = false;
		rafQueue = [];
		fullscreenEl = null;
		fullscreenEnabled = true;
		docFullscreenOverrides = {};

		(globalThis as any).HTMLElement = FakeElement;
		(globalThis as any).HTMLDetailsElement = FakeDetailsElement;
		(globalThis as any).CustomEvent = FakeEvent;
		(globalThis as any).requestAnimationFrame = (cb: () => void) => {
			rafQueue.push(cb);
			return rafQueue.length;
		};
		(globalThis as any).document = makeFakeDocument();
		(globalThis as any).window = {
			matchMedia: () => ({ matches: reducedMotion }),
			setTimeout: globalThis.setTimeout.bind(globalThis),
			clearTimeout: globalThis.clearTimeout.bind(globalThis),
		};
	});

	afterEach(() => {
		vi.useRealTimers();
		if (origDoc === undefined) delete (globalThis as any).document;
		else (globalThis as any).document = origDoc;
		if (origWin === undefined) delete (globalThis as any).window;
		else (globalThis as any).window = origWin;
		if (origHtmlEl === undefined) delete (globalThis as any).HTMLElement;
		else (globalThis as any).HTMLElement = origHtmlEl;
		if (origDetails === undefined) delete (globalThis as any).HTMLDetailsElement;
		else (globalThis as any).HTMLDetailsElement = origDetails;
		if (origCustomEvent === undefined) delete (globalThis as any).CustomEvent;
		else (globalThis as any).CustomEvent = origCustomEvent;
		globalThis.requestAnimationFrame = origRaf;
	});

	it('escapes all HTML metacharacters and coerces nullish values safely', async () => {
		const { escapeHtml } = await import('./ui');
		expect(escapeHtml(null)).toBe('');
		expect(escapeHtml(undefined)).toBe('');
		expect(escapeHtml(42)).toBe('42');
		expect(escapeHtml(`<a href="x" data-k='y'>a & b</a>`)).toBe(
			'&lt;a href=&quot;x&quot; data-k=&#39;y&#39;&gt;a &amp; b&lt;/a&gt;'
		);
	});

	it('applies Obsidian Dark and Daylight Neutral theme attributes without storage', async () => {
		const meta = new FakeElement('meta');
		const toggle = new FakeElement('button');
		byId.set('meta-theme-color', meta);
		byId.set('theme-toggle', toggle);

		const { applyTheme } = await import('./ui');
		applyTheme(true);
		expect(docRoot.getAttribute('data-theme')).toBe('dark');
		expect(meta.getAttribute('content')).toBe('#090a0d');
		expect(toggle.getAttribute('aria-pressed')).toBe('true');

		applyTheme(false);
		expect(docRoot.hasAttribute('data-theme')).toBe(false);
		expect(meta.getAttribute('content')).toBe('#e4e9f0');
		expect(toggle.getAttribute('aria-pressed')).toBe('false');

		// Safe no-op during SSR
		delete (globalThis as any).document;
		expect(() => applyTheme(true)).not.toThrow();
	});

	it('handles details elements and animated section accordions including rapid re-open and reduced motion', async () => {
		const { isSectionOpen, openSection, setSectionOpen } = await import('./ui');
		expect(isSectionOpen(null)).toBe(false);
		expect(() => setSectionOpen(null, true)).not.toThrow();

		const details = new FakeDetailsElement();
		setSectionOpen(details as any, true);
		expect(details.open).toBe(true);
		expect(isSectionOpen(details as any)).toBe(true);
		setSectionOpen(details as any, false);
		expect(details.open).toBe(false);

		const section = new FakeElement('section');
		const toggleBtn = new FakeElement('button');
		const content = new FakeElement('div');
		const bodyChild = new FakeElement('p');
		content.appendChild(bodyChild);
		content.hidden = true;
		section.setAttribute('data-open', 'false');
		section.queryMap.set(':scope > .card-header-summary .card-summary-toggle', toggleBtn);
		section.queryMap.set(':scope > .section-content', content);

		const toggles: boolean[] = [];
		section.addEventListener('section-toggle', (e: FakeEvent) => {
			toggles.push((e.detail as { open: boolean }).open);
		});

		openSection(section as any);
		expect(content.hidden).toBe(false);
		expect(content.children[0].classList.contains('section-content-inner')).toBe(true);
		expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
		expect(toggles).toEqual([true]);

		// Re-setting same state does not emit duplicate event
		setSectionOpen(section as any, true);
		expect(toggles).toEqual([true]);

		// Collapse, then re-open before timeout -> cancels collapse cleanup cleanly
		setSectionOpen(section as any, false);
		expect(content.inert).toBe(true);
		vi.advanceTimersByTime(100);
		setSectionOpen(section as any, true);
		vi.advanceTimersByTime(400);
		expect(content.hidden).toBe(false);
		expect(content.inert).toBe(false);

		// Transitionend on unrelated property does not hide early; grid-template-rows finishes collapse
		setSectionOpen(section as any, false);
		content.dispatchEvent(new FakeEvent('transitionend', { propertyName: 'opacity' }));
		expect(content.hidden).toBe(false);
		content.dispatchEvent(new FakeEvent('transitionend', { propertyName: 'grid-template-rows' }));
		expect(content.hidden).toBe(true);
		expect(content.inert).toBe(false);

		// Reduced motion uses short 20ms fallback timer
		reducedMotion = true;
		setSectionOpen(section as any, true);
		setSectionOpen(section as any, false);
		vi.advanceTimersByTime(19);
		expect(content.hidden).toBe(false);
		vi.advanceTimersByTime(1);
		expect(content.hidden).toBe(true);
	});

	it('binds section accordions idempotently and ignores clicks on interactive descendants', async () => {
		const section = new FakeElement('section');
		const toggleBtn = new FakeElement('button');
		const content = new FakeElement('div');
		section.setAttribute('data-open', 'false');
		section.queryMap.set(':scope > .card-header-summary .card-summary-toggle', toggleBtn);
		section.queryMap.set(':scope > .section-content', content);
		queryAllMap.set('section.card.section-accordion', [section]);

		const { initSectionAccordions, isSectionOpen } = await import('./ui');
		initSectionAccordions();
		initSectionAccordions(); // second call must be a no-op
		expect(toggleBtn.listeners.get('click')?.length).toBe(1);
		expect(content.hidden).toBe(true);
		expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');

		// Click on interactive link inside collapsed card must not expand
		const link = new FakeElement('a');
		link.closestMap.set('button, a, input, select, label', link);
		const linkEv = new FakeEvent('click');
		linkEv.target = link;
		section.dispatchEvent(linkEv);
		expect(isSectionOpen(section as any)).toBe(false);

		// Click on card header whitespace expands
		const hdr = new FakeElement('div');
		hdr.closestMap.set('button, a, input, select, label', null);
		const hdrEv = new FakeEvent('click');
		hdrEv.target = hdr;
		section.dispatchEvent(hdrEv);
		expect(isSectionOpen(section as any)).toBe(true);

		// Toggle button collapses
		toggleBtn.dispatchEvent(new FakeEvent('click'));
		expect(isSectionOpen(section as any)).toBe(false);
	});

	it('traps Tab focus in LIFO modals, restores opener, and detects active modals accurately', async () => {
		const opener = new FakeElement('button');
		opener.focus();

		const modal = new FakeElement('div');
		modal.classList.add('hidden');
		const firstBtn = new FakeElement('button');
		const lastBtn = new FakeElement('button');
		modal.appendChild(firstBtn);
		modal.appendChild(lastBtn);
		modal.queryMap.set(
			'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
			[firstBtn, lastBtn]
		);

		const { openModalFocus, closeModalFocus, getModalOpener, hasActiveModal } = await import('./ui');
		openModalFocus(modal as any);
		expect(modal.classList.contains('hidden')).toBe(false);
		expect(modal.getAttribute('aria-hidden')).toBe('false');
		expect(modal.getAttribute('tabindex')).toBe('-1');
		expect(getModalOpener(modal as any)).toBe(opener);

		flushRaf();
		expect(activeElementRef).toBe(firstBtn);

		// Shift+Tab from first wraps to last
		const wrapBack = dispatchDocKeydown('Tab', true);
		expect(wrapBack.defaultPrevented).toBe(true);
		expect(activeElementRef).toBe(lastBtn);

		// Tab from last wraps to first
		const wrapFwd = dispatchDocKeydown('Tab', false);
		expect(wrapFwd.defaultPrevented).toBe(true);
		expect(activeElementRef).toBe(firstBtn);

		// Ignored when defaultPrevented already set
		dispatchDocKeydown('Tab', false, true);
		expect(activeElementRef).toBe(firstBtn);

		// No focusables -> focuses modal container
		const emptyModal = new FakeElement('div');
		openModalFocus(emptyModal as any);
		flushRaf();
		expect(activeElementRef).toBe(emptyModal);
		const emptyTab = dispatchDocKeydown('Tab', false);
		expect(emptyTab.defaultPrevented).toBe(true);
		expect(emptyModal.focusCalls.length).toBeGreaterThanOrEqual(2);
		closeModalFocus(emptyModal as any, false);

		// Close restores hidden class, inert, aria-hidden, and original opener focus
		closeModalFocus(modal as any, true);
		expect(modal.classList.contains('hidden')).toBe(true);
		expect(modal.getAttribute('aria-hidden')).toBe('true');
		expect(modal.hasAttribute('inert')).toBe(true);
		flushRaf();
		expect(activeElementRef).toBe(opener);

		// hasActiveModal checks terminal modal and visible dialogs only
		expect(hasActiveModal()).toBe(false);
		const hiddenDialog = new FakeElement('div');
		hiddenDialog.classList.add('hidden');
		queryAllMap.set('[role="dialog"], #pixel-checker-modal', [hiddenDialog]);
		expect(hasActiveModal()).toBe(false);

		const visibleDialog = new FakeElement('div');
		queryAllMap.set('[role="dialog"], #pixel-checker-modal', [hiddenDialog, visibleDialog]);
		expect(hasActiveModal()).toBe(true);

		queryAllMap.set('[role="dialog"], #pixel-checker-modal', []);
		queryOneMap.set('.terminal-modal.open', new FakeElement('div'));
		expect(hasActiveModal()).toBe(true);
	});

	it('handles fullscreen request/exit guards and vendor fallbacks safely', async () => {
		const { requestElementFullscreen, exitAnyFullscreen } = await import('./ui');
		expect(await requestElementFullscreen(null)).toBe(false);

		fullscreenEnabled = false;
		(globalThis as any).document = makeFakeDocument();
		const el = new FakeElement('div') as any;
		el.requestFullscreen = vi.fn(async () => {});
		expect(await requestElementFullscreen(el)).toBe(false);
		expect(el.requestFullscreen).not.toHaveBeenCalled();

		fullscreenEnabled = true;
		(globalThis as any).document = makeFakeDocument();
		expect(await requestElementFullscreen(el)).toBe(true);
		expect(el.requestFullscreen).toHaveBeenCalledTimes(1);

		const webkitEl = new FakeElement('div') as any;
		webkitEl.webkitRequestFullscreen = vi.fn();
		expect(await requestElementFullscreen(webkitEl)).toBe(true);
		expect(webkitEl.webkitRequestFullscreen).toHaveBeenCalledTimes(1);

		const throwingEl = new FakeElement('div') as any;
		throwingEl.requestFullscreen = vi.fn(async () => {
			throw new Error('denied');
		});
		expect(await requestElementFullscreen(throwingEl)).toBe(false);

		// exitAnyFullscreen only exits when expectedEl matches or contains fullscreenElement
		const other = new FakeElement('div');
		fullscreenEl = el;
		const exitSpy = vi.fn(async () => {
			fullscreenEl = null;
		});
		docFullscreenOverrides = { exitFullscreen: exitSpy };
		(globalThis as any).document = makeFakeDocument();

		await exitAnyFullscreen(other as any);
		expect(exitSpy).not.toHaveBeenCalled();

		await exitAnyFullscreen(el as any);
		expect(exitSpy).toHaveBeenCalledTimes(1);
		expect(fullscreenEl).toBeNull();
	});
});
