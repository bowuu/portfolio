import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, closeModalFocus, escapeHtml, exitAnyFullscreen, openModalFocus } from './ui';

function collectSourceFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			files.push(...collectSourceFiles(fullPath));
		} else if (!entry.name.endsWith('.test.ts')) {
			files.push(fullPath);
		}
	}
	return files;
}

describe('theme & zero-storage invariants', () => {
	const originalDocument = (globalThis as any).document;

	afterEach(() => {
		if (originalDocument === undefined) {
			delete (globalThis as any).document;
		} else {
			(globalThis as any).document = originalDocument;
		}
	});

	it('updates data-theme, meta theme-color, and toggle aria-pressed via applyTheme', () => {
		const htmlAttrs = new Map<string, string>();
		const metaAttrs = new Map<string, string>();
		const toggleAttrs = new Map<string, string>();

		(globalThis as any).document = {
			documentElement: {
				setAttribute: (k: string, v: string) => htmlAttrs.set(k, v),
				removeAttribute: (k: string) => htmlAttrs.delete(k),
			},
			getElementById: (id: string) => {
				if (id === 'meta-theme-color') {
					return { setAttribute: (k: string, v: string) => metaAttrs.set(k, v) };
				}
				if (id === 'theme-toggle') {
					return { setAttribute: (k: string, v: string) => toggleAttrs.set(k, v) };
				}
				return null;
			},
		};

		applyTheme(false);
		expect(htmlAttrs.has('data-theme')).toBe(false);
		expect(metaAttrs.get('content')).toBe('#e4e9f0');
		expect(toggleAttrs.get('aria-pressed')).toBe('false');

		applyTheme(true);
		expect(htmlAttrs.get('data-theme')).toBe('dark');
		expect(metaAttrs.get('content')).toBe('#090a0d');
		expect(toggleAttrs.get('aria-pressed')).toBe('true');
	});

	it('defaults all entry pages to dark mode and uses zero browser storage APIs', () => {
		const root = process.cwd();
		const indexHtml = fs.readFileSync(path.join(root, 'src/pages/index.astro'), 'utf-8');
		const notFoundHtml = fs.readFileSync(path.join(root, 'src/pages/404.astro'), 'utf-8');
		const baseHead = fs.readFileSync(path.join(root, 'src/components/BaseHead.astro'), 'utf-8');

		expect(indexHtml).toContain('<html lang="en" data-theme="dark">');
		expect(notFoundHtml).toContain('<html lang="en" data-theme="dark">');
		expect(baseHead).toContain('id="meta-theme-color" content="#090a0d"');

		const storagePattern = /\b(localStorage|sessionStorage|indexedDB)\b|document\.cookie/;
		for (const filePath of collectSourceFiles(path.join(root, 'src'))) {
			const content = fs.readFileSync(filePath, 'utf-8');
			expect(content, `Unexpected client storage API in ${filePath}`).not.toMatch(storagePattern);
		}
	});

	it('escapes HTML special characters and ensures every Astro caller imports escapeHtml', () => {
		expect(escapeHtml(`<img src="x" onerror='alert(1 & 2)'>`)).toBe(
			'&lt;img src=&quot;x&quot; onerror=&#39;alert(1 &amp; 2)&#39;&gt;'
		);
		expect(escapeHtml(null)).toBe('');

		const root = process.cwd();
		for (const filePath of collectSourceFiles(path.join(root, 'src'))) {
			if (!filePath.endsWith('.astro')) continue;
			const content = fs.readFileSync(filePath, 'utf-8');
			if (/\bescapeHtml\s*\(/.test(content)) {
				expect(content, `Missing escapeHtml import in ${filePath}`).toMatch(
					/import\s*\{[^}]*\bescapeHtml\b[^}]*\}\s*from\s*['"][^'"]*\/ui['"]/
				);
			}
		}
	});

	it('preserves modal opener when openModalFocus is called re-entrantly while focus is inside the modal', () => {
		const origHtmlElement = (globalThis as any).HTMLElement;
		const origRaf = (globalThis as any).requestAnimationFrame;
		const origDoc = (globalThis as any).document;

		class FakeHTMLElement {
			isConnected = true;
			attrs = new Map<string, string>();
			classList = {
				classes: new Set<string>(),
				contains: (c: string) => this.classList.classes.has(c),
				add: (c: string) => this.classList.classes.add(c),
				remove: (c: string) => this.classList.classes.delete(c),
			};
			focus = vi.fn();
			contains(el: unknown) {
				return el === this || el === innerBtn;
			}
			hasAttribute(k: string) {
				return this.attrs.has(k);
			}
			setAttribute(k: string, v: string) {
				this.attrs.set(k, v);
			}
			removeAttribute(k: string) {
				this.attrs.delete(k);
			}
			querySelectorAll() {
				return [innerBtn];
			}
			getClientRects() {
				return [{}];
			}
		}

		const triggerBtn = new FakeHTMLElement();
		const innerBtn = new FakeHTMLElement();
		const modal = new FakeHTMLElement();
		const mockDoc = {
			activeElement: triggerBtn,
			addEventListener: vi.fn(),
		};

		(globalThis as any).HTMLElement = FakeHTMLElement;
		(globalThis as any).document = mockDoc;
		(globalThis as any).requestAnimationFrame = (cb: () => void) => {
			cb();
			return 1;
		};

		try {
			openModalFocus(modal as unknown as HTMLElement, innerBtn as unknown as HTMLElement);
			// Simulate focus now living inside the modal during a re-entrant openModalFocus call
			mockDoc.activeElement = innerBtn;
			openModalFocus(modal as unknown as HTMLElement, innerBtn as unknown as HTMLElement);
			closeModalFocus(modal as unknown as HTMLElement, true);
			expect(triggerBtn.focus).toHaveBeenCalledTimes(1);
		} finally {
			if (origHtmlElement === undefined) delete (globalThis as any).HTMLElement;
			else (globalThis as any).HTMLElement = origHtmlElement;
			if (origRaf === undefined) delete (globalThis as any).requestAnimationFrame;
			else (globalThis as any).requestAnimationFrame = origRaf;
			if (origDoc === undefined) delete (globalThis as any).document;
			else (globalThis as any).document = origDoc;
		}
	});

	it('scopes exitAnyFullscreen to expectedEl and its descendants', async () => {
		const origDoc = (globalThis as any).document;
		const exitFullscreen = vi.fn().mockResolvedValue(undefined);
		const child = { id: 'child' };
		const other = { id: 'other' };
		const owner = { contains: (el: unknown) => el === child };
		const mockDoc: any = { fullscreenElement: other, exitFullscreen };
		(globalThis as any).document = mockDoc;

		try {
			await exitAnyFullscreen(owner as unknown as Element);
			expect(exitFullscreen).not.toHaveBeenCalled();

			mockDoc.fullscreenElement = owner;
			await exitAnyFullscreen(owner as unknown as Element);
			expect(exitFullscreen).toHaveBeenCalledTimes(1);

			mockDoc.fullscreenElement = child;
			await exitAnyFullscreen(owner as unknown as Element);
			expect(exitFullscreen).toHaveBeenCalledTimes(2);
		} finally {
			if (origDoc === undefined) delete (globalThis as any).document;
			else (globalThis as any).document = origDoc;
		}
	});
});
