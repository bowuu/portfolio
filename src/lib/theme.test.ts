import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyTheme } from './ui';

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
});
