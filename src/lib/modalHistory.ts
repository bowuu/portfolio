// src/lib/modalHistory.ts
// Unified Android hardware/gesture Back button & modal history navigation manager

export interface ModalHistoryEntry {
	id: string;
	close: () => void;
	onEscape?: () => boolean | void;
}

const modalStack: ModalHistoryEntry[] = [];
const escapeFallbacks: Array<() => boolean> = [];
let isPoppingFromBrowser = false;
let pendingHistoryUnwind = 0;
let unwindScheduled = false;
let ignoredPopEvents = 0;
let savedScrollRestoration: ScrollRestoration | null = null;
let scrollRestorationTimer: ReturnType<typeof setTimeout> | null = null;
let unwindSafetyTimer: ReturnType<typeof setTimeout> | null = null;

function clearUnwindSafetyTimer() {
	if (unwindSafetyTimer !== null) {
		clearTimeout(unwindSafetyTimer);
		unwindSafetyTimer = null;
	}
}

function disableScrollRestorationDuringUnwind() {
	if (scrollRestorationTimer !== null) {
		clearTimeout(scrollRestorationTimer);
		scrollRestorationTimer = null;
	}
	if (typeof window === 'undefined' || !('scrollRestoration' in window.history)) return;
	if (savedScrollRestoration === null) {
		try {
			savedScrollRestoration = window.history.scrollRestoration;
			window.history.scrollRestoration = 'manual';
		} catch (_) {
			savedScrollRestoration = null;
		}
	}
}

function scheduleRestoreScrollRestoration(delayMs = 0) {
	if (typeof window === 'undefined' || savedScrollRestoration === null) return;
	if (scrollRestorationTimer !== null) {
		clearTimeout(scrollRestorationTimer);
	}
	scrollRestorationTimer = setTimeout(() => {
		scrollRestorationTimer = null;
		if (modalStack.length > 0 || pendingHistoryUnwind > 0 || ignoredPopEvents > 0) return;
		const prev = savedScrollRestoration;
		savedScrollRestoration = null;
		if (prev === null) return;
		try {
			if ('scrollRestoration' in window.history) {
				window.history.scrollRestoration = prev;
			}
		} catch (_) {}
	}, delayMs);
}

function scheduleHistoryUnwind() {
	if (unwindScheduled || typeof window === 'undefined') return;
	unwindScheduled = true;
	queueMicrotask(() => {
		unwindScheduled = false;
		if (pendingHistoryUnwind <= 0) return;
		const steps = pendingHistoryUnwind;
		pendingHistoryUnwind = 0;
		ignoredPopEvents += steps;
		// Prevent browser history traversal from cancelling intentional post-close smooth scrolls
		disableScrollRestorationDuringUnwind();
		try {
			window.history.go(-steps);
		} catch (_) {
			ignoredPopEvents = Math.max(0, ignoredPopEvents - steps);
			if (ignoredPopEvents === 0) scheduleRestoreScrollRestoration(0);
		}
		// Safety decay in case the runtime suppresses synthetic popstate events
		clearUnwindSafetyTimer();
		unwindSafetyTimer = setTimeout(() => {
			unwindSafetyTimer = null;
			if (ignoredPopEvents > 0) ignoredPopEvents = 0;
			scheduleRestoreScrollRestoration(0);
		}, 250);
	});
}

export function pushModalHistory(
	id: string,
	closeFn: () => void,
	onEscape?: () => boolean | void
) {
	if (typeof window === 'undefined') return;
	const existingIdx = modalStack.findIndex((m) => m.id === id);
	if (existingIdx !== -1) {
		modalStack[existingIdx] = { id, close: closeFn, onEscape };
		return;
	}
	// Mark the base history entry manual before pushState so unwinding never restores stale scroll
	disableScrollRestorationDuringUnwind();
	modalStack.push({ id, close: closeFn, onEscape });

	const state = { appletModalId: id, stackDepth: modalStack.length };
	try {
		if (pendingHistoryUnwind > 0) {
			// A sibling modal closed synchronously in the same turn (e.g. drawer -> dialog):
			// swap the closing entry in-place rather than racing async history.back() + pushState().
			pendingHistoryUnwind--;
			window.history.replaceState(state, '');
		} else {
			window.history.pushState(state, '');
		}
	} catch (_) {}
}

export function popModalHistory(id: string) {
	if (typeof window === 'undefined') return;
	const idx = modalStack.findIndex((m) => m.id === id);
	if (idx === -1) return;

	const isTop = idx === modalStack.length - 1;
	modalStack.splice(idx, 1);

	if (
		!isPoppingFromBrowser &&
		isTop &&
		window.history.state &&
		window.history.state.appletModalId === id
	) {
		pendingHistoryUnwind++;
		scheduleHistoryUnwind();
	} else if (modalStack.length === 0 && pendingHistoryUnwind === 0 && ignoredPopEvents === 0) {
		scheduleRestoreScrollRestoration(0);
	}
}

export function __resetModalHistoryForTests() {
	modalStack.length = 0;
	escapeFallbacks.length = 0;
	isPoppingFromBrowser = false;
	pendingHistoryUnwind = 0;
	unwindScheduled = false;
	ignoredPopEvents = 0;
	savedScrollRestoration = null;
	if (scrollRestorationTimer !== null) {
		clearTimeout(scrollRestorationTimer);
		scrollRestorationTimer = null;
	}
	clearUnwindSafetyTimer();
}

export function registerEscapeFallback(handler: () => boolean) {
	if (!escapeFallbacks.includes(handler)) {
		escapeFallbacks.push(handler);
	}
}

export function handleEscapeKey(): boolean {
	if (modalStack.length > 0) {
		const top = modalStack[modalStack.length - 1];
		if (top.onEscape?.() === true) {
			return true;
		}
		if (typeof top.close === 'function') {
			top.close();
			return true;
		}
	}
	for (let i = escapeFallbacks.length - 1; i >= 0; i--) {
		if (escapeFallbacks[i]()) {
			return true;
		}
	}
	return false;
}

export function handleBrowserPopState() {
	if (ignoredPopEvents > 0) {
		ignoredPopEvents--;
		if (ignoredPopEvents === 0) {
			clearUnwindSafetyTimer();
			// Restore on next macrotask so post-popstate scroll restoration still sees 'manual'
			scheduleRestoreScrollRestoration(0);
		}
		return;
	}
	if (modalStack.length > 0) {
		isPoppingFromBrowser = true;
		try {
			const topModal = modalStack.pop();
			if (topModal && typeof topModal.close === 'function') {
				topModal.close();
			}
		} finally {
			isPoppingFromBrowser = false;
		}
		if (modalStack.length === 0) {
			scheduleRestoreScrollRestoration(0);
		}
	}
}

// Global popstate & Escape listeners for browser Back, swipe gesture, and modal dismissal
if (typeof window !== 'undefined') {
	window.addEventListener('popstate', handleBrowserPopState);
	window.addEventListener(
		'keydown',
		(e: KeyboardEvent) => {
			if (e.key !== 'Escape' && e.key !== 'Esc') return;
			if (handleEscapeKey()) {
				e.preventDefault();
				e.stopPropagation();
			}
		},
		true
	);

	(window as any).__pushModalHistory = pushModalHistory;
	(window as any).__popModalHistory = popModalHistory;
	(window as any).__registerEscapeFallback = registerEscapeFallback;
}
