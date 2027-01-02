import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	__resetModalHistoryForTests,
	handleBrowserPopState,
	handleEscapeKey,
	popModalHistory,
	pushModalHistory,
	registerEscapeFallback,
} from './modalHistory';

describe('modalHistory', () => {
	const originalWindow = (globalThis as any).window;
	let currentState: unknown = null;
	let pushStateSpy: ReturnType<typeof vi.fn>;
	let replaceStateSpy: ReturnType<typeof vi.fn>;
	let goSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useFakeTimers();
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

	afterEach(() => {
		__resetModalHistoryForTests();
		if (originalWindow === undefined) delete (globalThis as any).window;
		else (globalThis as any).window = originalWindow;
		vi.useRealTimers();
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
		vi.runAllTimers();
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');
	});

	it('does not push duplicate history entries when re-pushing an already stacked modal id', () => {
		const closeA1 = vi.fn();
		const closeA2 = vi.fn();
		pushModalHistory('modal-a', closeA1);
		expect(pushStateSpy).toHaveBeenCalledTimes(1);

		pushModalHistory('modal-a', closeA2);
		expect(pushStateSpy).toHaveBeenCalledTimes(1);

		expect(handleEscapeKey()).toBe(true);
		expect(closeA1).not.toHaveBeenCalled();
		expect(closeA2).toHaveBeenCalledTimes(1);
	});

	it('restores scrollRestoration when popping a modal whose history state does not match top', () => {
		pushModalHistory('modal-a', vi.fn());
		expect((globalThis as any).window.history.scrollRestoration).toBe('manual');
		currentState = { somethingElse: true };

		popModalHistory('modal-a');
		expect(goSpy).not.toHaveBeenCalled();
		vi.runAllTimers();
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');
	});

	it('preserves existing history.state fields when pushing modal entries', () => {
		currentState = { route: 'home', tab: 2 };
		pushModalHistory('modal-a', vi.fn());
		expect(pushStateSpy).toHaveBeenCalledWith(
			{ route: 'home', tab: 2, appletModalId: 'modal-a', stackDepth: 1 },
			''
		);
	});

	it('unwinds both entries accurately on synchronous double-pop', async () => {
		pushModalHistory('modal-a', vi.fn());
		pushModalHistory('modal-b', vi.fn());

		popModalHistory('modal-b');
		popModalHistory('modal-a');

		await Promise.resolve();
		expect(goSpy).toHaveBeenCalledTimes(1);
		expect(goSpy).toHaveBeenCalledWith(-2);
	});

	it('drains orphaned entries cleanly after out-of-order pop', async () => {
		const closeA = vi.fn();
		const closeB = vi.fn();
		pushModalHistory('modal-a', closeA);
		pushModalHistory('modal-b', closeB);

		// Close A underneath B: must not unwind yet
		popModalHistory('modal-a');
		await Promise.resolve();
		expect(goSpy).not.toHaveBeenCalled();

		// Closing B unwinds both B and orphaned A
		popModalHistory('modal-b');
		await Promise.resolve();
		expect(goSpy).toHaveBeenCalledTimes(1);
		expect(goSpy).toHaveBeenCalledWith(-2);
	});

	it('unwinds orphaned entries after genuine Back closes top modal', async () => {
		const closeB = vi.fn();
		pushModalHistory('modal-a', vi.fn());
		pushModalHistory('modal-b', closeB);

		popModalHistory('modal-a');
		handleBrowserPopState();
		expect(closeB).toHaveBeenCalledTimes(1);

		await Promise.resolve();
		expect(goSpy).toHaveBeenCalledWith(-1);
	});

	it('uses replaceState without go(-1) when popping with replaceForNavigation', async () => {
		currentState = { existing: 'ok' };
		pushModalHistory('mobile-menu', vi.fn());
		popModalHistory('mobile-menu', { replaceForNavigation: true });

		await Promise.resolve();
		expect(goSpy).not.toHaveBeenCalled();
		expect(replaceStateSpy).toHaveBeenCalledWith({ existing: 'ok' }, '');
		vi.runAllTimers();
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');
	});

	it('drains orphaned pushed entries during replaceForNavigation without racing go(-1)', async () => {
		pushModalHistory('modal-a', vi.fn());
		pushModalHistory('mobile-menu', vi.fn());

		// Close modal-a underneath, leaving an orphaned entry in pushedEntries
		popModalHistory('modal-a');
		expect((globalThis as any).window.history.scrollRestoration).toBe('manual');

		popModalHistory('mobile-menu', { replaceForNavigation: true });
		await Promise.resolve();
		expect(goSpy).not.toHaveBeenCalled();
		expect(replaceStateSpy).toHaveBeenCalledTimes(1);
		vi.runAllTimers();
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');
	});

	it('tolerates throwing history methods without leaving stuck scrollRestoration', async () => {
		pushStateSpy.mockImplementationOnce(() => {
			throw new Error('pushState blocked');
		});
		pushModalHistory('modal-a', vi.fn());
		vi.runAllTimers();
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');

		pushModalHistory('modal-b', vi.fn());
		goSpy.mockImplementationOnce(() => {
			throw new Error('go blocked');
		});
		popModalHistory('modal-b');
		await Promise.resolve();
		vi.runAllTimers();
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');

		pushModalHistory('modal-c', vi.fn());
		replaceStateSpy.mockImplementationOnce(() => {
			throw new Error('replaceState blocked');
		});
		popModalHistory('modal-c', { replaceForNavigation: true });
		vi.runAllTimers();
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');
	});

	it('decays ignoredPopEvents via safety timer if the browser suppresses synthetic popstate', async () => {
		pushModalHistory('modal-a', vi.fn());
		popModalHistory('modal-a');
		await Promise.resolve();
		expect(goSpy).toHaveBeenCalledWith(-1);
		expect((globalThis as any).window.history.scrollRestoration).toBe('manual');

		// Browser never fires synthetic popstate; safety timer (250ms) clears ignoredPopEvents and restores scrollRestoration
		vi.advanceTimersByTime(260);
		expect((globalThis as any).window.history.scrollRestoration).toBe('auto');

		// Subsequent real Back on a newly opened modal must not be swallowed
		const closeB = vi.fn();
		pushModalHistory('modal-b', closeB);
		handleBrowserPopState();
		expect(closeB).toHaveBeenCalledTimes(1);
	});

	it('uses pushState (not replaceState) when opening a modal after a multi-entry unwind', async () => {
		pushModalHistory('modal-a', vi.fn());
		pushModalHistory('modal-b', vi.fn());
		popModalHistory('modal-b');
		popModalHistory('modal-a');
		pushStateSpy.mockClear();
		replaceStateSpy.mockClear();

		// pendingHistoryUnwind === 2: must pushState instead of replaceState
		pushModalHistory('modal-c', vi.fn());
		expect(pushStateSpy).toHaveBeenCalledTimes(1);
		expect(replaceStateSpy).not.toHaveBeenCalled();
	});

	it('strips modal fields to null when replaceForNavigation leaves no state keys, and ignores unknown pops', () => {
		handleBrowserPopState(); // empty stack no-op
		popModalHistory('missing-modal'); // unknown id no-op

		currentState = null;
		pushModalHistory('mobile-menu', vi.fn());
		popModalHistory('mobile-menu', { replaceForNavigation: true });
		expect(replaceStateSpy).toHaveBeenCalledWith(null, '');
	});

	it('deduplicates Escape fallbacks, runs them in LIFO order, and tolerates throwing close hooks', () => {
		const order: string[] = [];
		const fb1 = vi.fn(() => {
			order.push('fb1');
			return false;
		});
		const fb2 = vi.fn(() => {
			order.push('fb2');
			return true;
		});
		registerEscapeFallback(fb1);
		registerEscapeFallback(fb1); // duplicate ignored
		registerEscapeFallback(fb2);

		expect(handleEscapeKey()).toBe(true);
		expect(order).toEqual(['fb2']);
		expect(fb1).not.toHaveBeenCalled();

		// Throwing close during browser Back must still reset internal isPoppingFromBrowser guard
		pushModalHistory('modal-throw', () => {
			throw new Error('close boom');
		});
		expect(() => handleBrowserPopState()).toThrow('close boom');

		const closeNext = vi.fn();
		pushModalHistory('modal-next', closeNext);
		popModalHistory('modal-next');
		// If isPoppingFromBrowser remained stuck true, go(-1) would never be queued
		return Promise.resolve().then(() => {
			expect(goSpy).toHaveBeenCalledWith(-1);
		});
	});
});
