// src/lib/modalHistory.ts
// Unified Android hardware/gesture Back button & modal history navigation manager

export interface ModalHistoryEntry {
	id: string;
	close: () => void;
}

const modalStack: ModalHistoryEntry[] = [];
let isPoppingFromBrowser = false;
let pendingHistoryUnwind = 0;
let unwindScheduled = false;
let ignoredPopEvents = 0;

function scheduleHistoryUnwind() {
	if (unwindScheduled || typeof window === 'undefined') return;
	unwindScheduled = true;
	queueMicrotask(() => {
		unwindScheduled = false;
		if (pendingHistoryUnwind <= 0) return;
		const steps = pendingHistoryUnwind;
		pendingHistoryUnwind = 0;
		ignoredPopEvents += steps;
		try {
			window.history.go(-steps);
		} catch (_) {
			ignoredPopEvents = Math.max(0, ignoredPopEvents - steps);
		}
		// Safety decay in case the runtime suppresses synthetic popstate events
		setTimeout(() => {
			if (ignoredPopEvents > 0) ignoredPopEvents = 0;
		}, 120);
	});
}

export function pushModalHistory(id: string, closeFn: () => void) {
	if (typeof window === 'undefined') return;
	const existingIdx = modalStack.findIndex((m) => m.id === id);
	if (existingIdx !== -1) {
		modalStack.splice(existingIdx, 1);
	}
	modalStack.push({ id, close: closeFn });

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
	}
}

export function __resetModalHistoryForTests() {
	modalStack.length = 0;
	isPoppingFromBrowser = false;
	pendingHistoryUnwind = 0;
	unwindScheduled = false;
	ignoredPopEvents = 0;
}

export function handleBrowserPopState() {
	if (ignoredPopEvents > 0) {
		ignoredPopEvents--;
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
	}
}

// Global popstate listener for Android Back button, swipe gesture, and browser navigation
if (typeof window !== 'undefined') {
	window.addEventListener('popstate', handleBrowserPopState);

	(window as any).__pushModalHistory = pushModalHistory;
	(window as any).__popModalHistory = popModalHistory;
}
