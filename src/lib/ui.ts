// src/lib/ui.ts
// Shared UI helpers for accessible accordions, modal focus trapping, and safe HTML escaping.

const FOCUSABLE_SELECTOR =
	'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const openerStack: Array<{ modal: HTMLElement; opener: HTMLElement | null }> = [];
const hiddenClassModals = new WeakSet<HTMLElement>();
const collapseCleanups = new WeakMap<Element, () => void>();
let focusTrapBound = false;

export function escapeHtml(value: unknown): string {
	const str = value == null ? '' : String(value);
	return str
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** Apply Obsidian Dark or Daylight Neutral theme to the current document without client storage. */
export function applyTheme(isDark: boolean): void {
	if (typeof document === 'undefined') return;
	if (isDark) {
		document.documentElement.setAttribute('data-theme', 'dark');
	} else {
		document.documentElement.removeAttribute('data-theme');
	}
	const metaTheme = document.getElementById('meta-theme-color');
	if (metaTheme) {
		metaTheme.setAttribute('content', isDark ? '#090a0d' : '#e4e9f0');
	}
	const toggleBtn = document.getElementById('theme-toggle');
	if (toggleBtn) {
		toggleBtn.setAttribute('aria-pressed', String(isDark));
	}
}

export function isSectionOpen(el: Element | null): boolean {
	if (!el) return false;
	if (el instanceof HTMLDetailsElement) return el.open;
	return el.getAttribute('data-open') === 'true';
}

function ensureSectionInner(content: HTMLElement): void {
	const first = content.firstElementChild;
	if (first && content.children.length === 1 && first.classList.contains('section-content-inner')) {
		return;
	}
	const inner = document.createElement('div');
	inner.className = 'section-content-inner';
	while (content.firstChild) {
		inner.appendChild(content.firstChild);
	}
	content.appendChild(inner);
}

export function setSectionOpen(el: Element | null, open: boolean): void {
	if (!el) return;
	if (el instanceof HTMLDetailsElement) {
		el.open = open;
		return;
	}
	const prev = el.getAttribute('data-open') === 'true';
	const toggleBtn = el.querySelector(':scope > .card-header-summary .card-summary-toggle');
	const content = el.querySelector(':scope > .section-content') as HTMLElement | null;

	const prevCleanup = collapseCleanups.get(el);
	if (prevCleanup) {
		prevCleanup();
		collapseCleanups.delete(el);
	}

	if (content) {
		ensureSectionInner(content);
	}

	if (open) {
		if (content) {
			content.inert = false;
			if (content.hidden) {
				content.hidden = false;
				// Commit the collapsed 0fr/opacity:0 frame before flipping data-open so CSS transitions run smoothly
				void content.offsetHeight;
			}
		}
		el.setAttribute('data-open', 'true');
		if (toggleBtn) {
			toggleBtn.setAttribute('aria-expanded', 'true');
		}
	} else {
		el.setAttribute('data-open', 'false');
		if (toggleBtn) {
			toggleBtn.setAttribute('aria-expanded', 'false');
		}
		if (content && !content.hidden) {
			content.inert = true;
			const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
			let finished = false;
			let timerId: number | undefined;

			const finishCollapse = () => {
				if (finished) return;
				finished = true;
				cleanup();
				if (!isSectionOpen(el)) {
					content.hidden = true;
					content.inert = false;
				}
			};

			const onTransitionEnd = (e: Event) => {
				const te = e as TransitionEvent;
				if (te.target === content && te.propertyName === 'grid-template-rows') {
					finishCollapse();
				}
			};

			const cleanup = () => {
				if (timerId !== undefined) {
					window.clearTimeout(timerId);
					timerId = undefined;
				}
				content.removeEventListener('transitionend', onTransitionEnd);
				if (collapseCleanups.get(el) === cleanup) {
					collapseCleanups.delete(el);
				}
			};

			collapseCleanups.set(el, cleanup);
			content.addEventListener('transitionend', onTransitionEnd);
			timerId = window.setTimeout(finishCollapse, reducedMotion ? 20 : 340);
		}
	}

	if (prev !== open) {
		el.dispatchEvent(new CustomEvent('section-toggle', { detail: { open } }));
	}
}

export function openSection(el: Element | null): void {
	setSectionOpen(el, true);
}

export function initSectionAccordions(): void {
	document.querySelectorAll('section.card.section-accordion').forEach((section) => {
		if ((section as HTMLElement).dataset.accordionBound === '1') return;
		(section as HTMLElement).dataset.accordionBound = '1';

		const isOpen = section.getAttribute('data-open') === 'true';
		const content = section.querySelector(':scope > .section-content') as HTMLElement | null;
		const toggleBtn = section.querySelector(':scope > .card-header-summary .card-summary-toggle') as HTMLButtonElement | null;

		if (content) {
			ensureSectionInner(content);
			content.hidden = !isOpen;
			content.inert = false;
		}
		if (toggleBtn) {
			toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
			toggleBtn.addEventListener('click', () => {
				setSectionOpen(section, !isSectionOpen(section));
			});
		}

		// Allow clicking anywhere on a collapsed card body/header bar (outside interactive controls) to expand
		section.addEventListener('click', (e) => {
			if (isSectionOpen(section)) return;
			const target = e.target as HTMLElement | null;
			if (!target) return;
			if (target.closest('button, a, input, select, label')) return;
			setSectionOpen(section, true);
		});
	});
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
	return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
		(el) => !el.hasAttribute('inert') && el.getClientRects().length > 0
	);
}

function ensureFocusTrapListener() {
	if (focusTrapBound || typeof document === 'undefined') return;
	focusTrapBound = true;
	document.addEventListener('keydown', (e) => {
		if (e.defaultPrevented || e.key !== 'Tab' || openerStack.length === 0) return;
		const top = openerStack[openerStack.length - 1];
		const modal = top.modal;
		if (!modal || modal.classList.contains('hidden') || modal.hasAttribute('inert')) return;

		const focusables = getFocusableElements(modal);
		if (focusables.length === 0) {
			e.preventDefault();
			modal.focus({ preventScroll: true });
			return;
		}
		const first = focusables[0];
		const last = focusables[focusables.length - 1];
		const active = document.activeElement as HTMLElement | null;

		if (e.shiftKey) {
			if (!active || active === first || !modal.contains(active)) {
				e.preventDefault();
				last.focus({ preventScroll: true });
			}
		} else {
			if (!active || active === last || !modal.contains(active)) {
				e.preventDefault();
				first.focus({ preventScroll: true });
			}
		}
	});
}

export function getModalOpener(modalEl: HTMLElement | null): HTMLElement | null {
	if (!modalEl) return null;
	const found = openerStack.find((item) => item.modal === modalEl);
	return found ? found.opener : null;
}

export function openModalFocus(modalEl: HTMLElement | null, initialFocus?: HTMLElement | null): void {
	if (!modalEl) return;
	ensureFocusTrapListener();
	const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	const existingIdx = openerStack.findIndex((item) => item.modal === modalEl);
	let prevOpener: HTMLElement | null = null;
	if (existingIdx !== -1) {
		prevOpener = openerStack[existingIdx].opener;
		openerStack.splice(existingIdx, 1);
	}
	const opener = active && !modalEl.contains(active) ? active : prevOpener;
	openerStack.push({ modal: modalEl, opener });

	if (modalEl.classList.contains('hidden')) {
		hiddenClassModals.add(modalEl);
		modalEl.classList.remove('hidden');
	}
	modalEl.removeAttribute('inert');
	modalEl.setAttribute('aria-hidden', 'false');
	if (!modalEl.hasAttribute('tabindex')) {
		modalEl.setAttribute('tabindex', '-1');
	}

	requestAnimationFrame(() => {
		const target =
			initialFocus && !initialFocus.hasAttribute('disabled') && initialFocus.getClientRects().length > 0
				? initialFocus
				: getFocusableElements(modalEl)[0] || modalEl;
		try {
			target.focus({ preventScroll: true });
		} catch (_) {}
	});
}

export function closeModalFocus(modalEl: HTMLElement | null, restoreFocus = true): void {
	if (!modalEl) return;
	if (hiddenClassModals.has(modalEl)) {
		modalEl.classList.add('hidden');
	}
	modalEl.setAttribute('aria-hidden', 'true');
	modalEl.setAttribute('inert', '');

	const idx = openerStack.findIndex((item) => item.modal === modalEl);
	let opener: HTMLElement | null = null;
	if (idx !== -1) {
		opener = openerStack[idx].opener;
		openerStack.splice(idx, 1);
	}
	if (restoreFocus && opener && opener.isConnected) {
		requestAnimationFrame(() => {
			try {
				opener?.focus({ preventScroll: true });
			} catch (_) {}
		});
	}
}

export function hasActiveModal(): boolean {
	if (typeof document === 'undefined') return false;
	if (document.querySelector('.terminal-modal.open')) return true;
	const dialogs = document.querySelectorAll('[role="dialog"], #pixel-checker-modal');
	for (const el of dialogs) {
		if (!el.closest('.hidden, [inert], [aria-hidden="true"]')) {
			return true;
		}
	}
	return false;
}

export async function requestElementFullscreen(el: HTMLElement | null): Promise<boolean> {
	if (!el) return false;
	const doc = document as Document & {
		webkitFullscreenEnabled?: boolean;
		mozFullScreenEnabled?: boolean;
		msFullscreenEnabled?: boolean;
	};
	const fsEnabled =
		doc.fullscreenEnabled ??
		doc.webkitFullscreenEnabled ??
		doc.mozFullScreenEnabled ??
		doc.msFullscreenEnabled;
	if (fsEnabled === false) return false;
	try {
		if (el.requestFullscreen) {
			await el.requestFullscreen();
			return true;
		}
		const anyEl = el as any;
		if (anyEl.webkitRequestFullscreen) {
			anyEl.webkitRequestFullscreen();
			return true;
		}
		if (anyEl.mozRequestFullScreen) {
			anyEl.mozRequestFullScreen();
			return true;
		}
		if (anyEl.msRequestFullscreen) {
			anyEl.msRequestFullscreen();
			return true;
		}
	} catch (_) {}
	return false;
}

export async function exitAnyFullscreen(expectedEl?: Element | null): Promise<void> {
	if (typeof document === 'undefined') return;
	const anyDoc = document as any;
	const fsEl: Element | null =
		document.fullscreenElement ||
		anyDoc.webkitFullscreenElement ||
		anyDoc.mozFullScreenElement ||
		anyDoc.msFullscreenElement ||
		null;
	if (!fsEl) return;
	if (expectedEl && fsEl !== expectedEl && !expectedEl.contains(fsEl)) return;
	try {
		if (document.exitFullscreen) {
			await document.exitFullscreen();
		} else if (anyDoc.webkitExitFullscreen) {
			anyDoc.webkitExitFullscreen();
		} else if (anyDoc.mozCancelFullScreen) {
			anyDoc.mozCancelFullScreen();
		} else if (anyDoc.msExitFullscreen) {
			anyDoc.msExitFullscreen();
		}
	} catch (_) {}
}

if (typeof window !== 'undefined') {
	(window as any).__openSection = openSection;
}
