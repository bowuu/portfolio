import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
	__resetModalHistoryForTests,
	handleBrowserPopState,
	handleEscapeKey,
	popModalHistory,
	pushModalHistory,
	registerEscapeFallback,
} from './modalHistory';

describe('modalHistory', () => {
	let currentState: unknown = null;
	let pushStateSpy: ReturnType<typeof vi.fn>;
	let replaceStateSpy: ReturnType<typeof vi.fn>;
	let goSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		currentState = null;
		pushStateSpy = vi.fn((state: unknown) => {
			currentState = state;
		});
		replaceStateSpy = vi.fn((state: unknown) => {
			currentState = state;
		});
		goSpy = vi.fn();

		(globalThis as any).window = {
			addEventListener: vi.fn(),
			history: {
				scrollRestoration: 'auto',
				get state() {
					return currentState;
				},
				pushState: pushStateSpy,
				replaceState: replaceStateSpy,
				go: goSpy,
			},
		};
		__resetModalHistoryForTests();
	});

	it('pushes history on open and unwinds via microtask when popped alone', async () => {
		const closeA = vi.fn();
		pushModalHistory('modal-a', closeA);
		expect(pushStateSpy).toHaveBeenCalledWith({ appletModalId: 'modal-a', stackDepth: 1 }, '');

		popModalHistory('modal-a');
		expect(goSpy).not.toHaveBeenCalled();

		await Promise.resolve();
		expect(goSpy).toHaveBeenCalledWith(-1);
	});

	it('uses replaceState instead of racing history.back() when switching modals in the same turn', async () => {
		const closeA = vi.fn();
		const closeB = vi.fn();

		pushModalHistory('terminal-modal', closeA);
		popModalHistory('terminal-modal');
		pushModalHistory('codec-modal', closeB);

		await Promise.resolve();

		expect(goSpy).not.toHaveBeenCalled();
		expect(replaceStateSpy).toHaveBeenCalledWith({ appletModalId: 'codec-modal', stackDepth: 1 }, '');
		expect(closeB).not.toHaveBeenCalled();

		// Subsequent genuine Back button closes modal B
		handleBrowserPopState();
		expect(closeB).toHaveBeenCalledTimes(1);
	});

	it('ignores synthetic popstate events triggered by own history.go(-1) unwind', async () => {
		const closeA = vi.fn();
		const closeB = vi.fn();

		pushModalHistory('modal-a', closeA);
		pushModalHistory('modal-b', closeB);
		popModalHistory('modal-b');

		await Promise.resolve();
		expect(goSpy).toHaveBeenCalledWith(-1);

		// Simulate the browser delivering the popstate for modal-b's programmatic unwind:
		handleBrowserPopState();
		expect(closeA).not.toHaveBeenCalled();

		// Next real Back closes modal-a:
		handleBrowserPopState();
		expect(closeA).toHaveBeenCalledTimes(1);
	});

	it('dismisses modals in strict LIFO order on Escape and respects onEscape hooks', () => {
		const closeA = vi.fn(() => popModalHistory('modal-a'));
		const closeB = vi.fn(() => popModalHistory('modal-b'));
		let stepConsumed = true;
		const onEscapeB = vi.fn(() => {
			if (stepConsumed) {
				stepConsumed = false;
				return true;
			}
			return false;
		});

		pushModalHistory('modal-a', closeA);
		pushModalHistory('modal-b', closeB, onEscapeB);

		expect(handleEscapeKey()).toBe(true);
		expect(onEscapeB).toHaveBeenCalledTimes(1);
		expect(closeB).not.toHaveBeenCalled();

		expect(handleEscapeKey()).toBe(true);
		expect(closeB).toHaveBeenCalledTimes(1);
		expect(closeA).not.toHaveBeenCalled();

		expect(handleEscapeKey()).toBe(true);
		expect(closeA).toHaveBeenCalledTimes(1);
		expect(handleEscapeKey()).toBe(false);
	});

	it('invokes registered Escape fallbacks only when no modal is stacked', () => {
		const fallback = vi.fn(() => true);
		registerEscapeFallback(fallback);

		const closeA = vi.fn(() => popModalHistory('modal-a'));
		pushModalHistory('modal-a', closeA);

		expect(handleEscapeKey()).toBe(true);
		expect(closeA).toHaveBeenCalledTimes(1);
		expect(fallback).not.toHaveBeenCalled();

		expect(handleEscapeKey()).toBe(true);
		expect(fallback).toHaveBeenCalledTimes(1);
	});

	it('temporarily sets scrollRestoration to manual during unwind and restores it after synthetic popstate', async () => {
		const closeA = vi.fn();
		pushModalHistory('lab-extras-modal', closeA);
		expect((globalThis as any).window.history.scrollRestoration).toBe('manual');

		popModalHistory('lab-extras-modal');
		await Promise.resolve();
		expect(goSpy).toHaveBeenCalledWith(-1);
		expect((globalThis as any).window.history.scrollRestoration).toBe('manual');

		handleBrowserPopState();
		// Still manual synchronously during popstate so browser post-popstate scroll restoration skips
		expect((globalThis as any).window.history.scrollRestoration).toBe('manual');
		await new Promise((r) => setTimeout(r, 10));
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');
	});
});
