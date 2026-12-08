import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
	__resetModalHistoryForTests,
	handleBrowserPopState,
	popModalHistory,
	pushModalHistory,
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
});
