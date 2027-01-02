import { beforeEach, describe, expect, it } from 'vitest';
import {
	autocompletePath,
	changeDirectory,
	getCwd,
	getNode,
	grepFile,
	headFile,
	highlightRawMatch,
	listDirectory,
	readFile,
	resetCwd,
	resolvePath,
	tailFile,
	tree,
} from './vfs';

describe('vfs', () => {
	beforeEach(() => {
		resetCwd();
	});

	it('does not corrupt HTML entities when highlighting raw matches', () => {
		const raw = 'const ok = a < b && count > 0; // "quoted"';
		const res = highlightRawMatch(raw, 'lt');
		expect(res).toBe('const ok = a &lt; b &amp;&amp; count &gt; 0; // &quot;quoted&quot;');
		expect(res).not.toContain('&<span');
	});

	it('safely highlights special HTML characters in raw search terms', () => {
		const highlighted = highlightRawMatch('if (x < y && y < z)', '<');
		expect(highlighted).toBe('if (x <span class="term-hl">&lt;</span> y &amp;&amp; y <span class="term-hl">&lt;</span> z)');
	});

	it('resolves home, relative, and clamped parent paths', () => {
		expect(resolvePath('~')).toBe('/home/guest/portfolio');
		expect(resolvePath('~/src/../README.md')).toBe('/home/guest/portfolio/README.md');
		expect(resolvePath('../../../../etc/os-release', '/home/guest/portfolio')).toBe('/etc/os-release');
	});

	it('excludes server API routes, private docs, and wrangler deploy config while keeping legitimate src files', () => {
		expect(getNode('/home/guest/portfolio/package.json')).not.toBeNull();
		expect(getNode('/home/guest/portfolio/src/pages/index.astro')).not.toBeNull();
		expect(getNode('/home/guest/portfolio/src/lib/opticalLoop.ts')).not.toBeNull();
		expect(getNode('/home/guest/portfolio/wrangler.json')).toBeNull();
		expect(getNode('/home/guest/portfolio/AGENTS.md')).toBeNull();
		expect(getNode('/home/guest/portfolio/.github/workflows/ci.yml')).toBeNull();
		expect(getNode('/home/guest/portfolio/.env')).toBeNull();
		expect(getNode('/home/guest/portfolio/package-lock.json')).toBeNull();
		expect(getNode('/home/guest/portfolio/worker-configuration.d.ts')).toBeNull();
		expect(getNode('/home/guest/portfolio/src/pages/api/visitor-counter.ts')).toBeNull();
		expect(getNode('/home/guest/portfolio/src/pages/api/visitor-info.ts')).toBeNull();
		expect(getNode('/home/guest/portfolio/src/pages/api/ping.ts')).toBeNull();
		expect(getNode('/home/guest/portfolio/src/env.d.ts')).toBeNull();
		expect(getNode('/home/guest/portfolio/src/lib/vfs.test.ts')).toBeNull();
	});

	it('caps oversized grep results and rejects empty pattern or missing target', () => {
		expect(grepFile('', 'package.json').success).toBe(false);
		expect(grepFile('astro', '').success).toBe(false);
		const huge = grepFile('a', '/home/guest/portfolio/src/lib/easterEggs.ts');
		expect(huge.success).toBe(true);
		expect(huge.output).toContain('[Truncated: showing first 200 of ');
		expect(huge.output.split('\n')).toHaveLength(201);
	});

	it('escapes regex metacharacters in grepFile and truncates huge files in readFile', () => {
		const grepRes = grepFile('("astro"', 'package.json');
		expect(grepRes.success).toBe(true);
		const catRes = readFile('/home/guest/portfolio/src/lib/easterEggs.ts');
		expect(catRes.success).toBe(true);
		expect(catRes.output).toContain('[Truncated: showing lines 1–400');
		expect(catRes.output).toContain('&lt;pattern&gt;');
		expect(catRes.output).not.toContain('grep <pattern>');
	});

	it('escapes <pattern> in the readFile tip for 81–400 line files', () => {
		const catRes = readFile('/home/guest/portfolio/src/lib/modalHistory.ts');
		expect(catRes.success).toBe(true);
		expect(catRes.output).toContain('Tip: File has');
		expect(catRes.output).toContain('grep &lt;pattern&gt;');
		expect(catRes.output).not.toContain('grep <pattern>');
	});

	it('resets working directory and previous directory cleanly with resetCwd()', () => {
		expect(changeDirectory('/etc').success).toBe(true);
		expect(getCwd()).toBe('/etc');
		resetCwd();
		expect(getCwd()).toBe('/home/guest/portfolio');
		expect(changeDirectory('-').newCwd).toBe('/home/guest/portfolio');
	});

	it('handles changeDirectory for relative, home, previous, missing, and file paths', () => {
		expect(changeDirectory('src/lib').newCwd).toBe('/home/guest/portfolio/src/lib');
		expect(changeDirectory('..').newCwd).toBe('/home/guest/portfolio/src');
		expect(changeDirectory('-').newCwd).toBe('/home/guest/portfolio/src/lib');
		expect(changeDirectory('~').newCwd).toBe('/home/guest/portfolio');
		expect(changeDirectory('no-such-dir').success).toBe(false);
		expect(changeDirectory('package.json').success).toBe(false);
	});

	it('lists directories in compact, -a, -l, -lh, single-file, and error modes', () => {
		const compact = listDirectory('src');
		expect(compact.success).toBe(true);
		expect(compact.output).toContain('components/');

		const withHidden = listDirectory('/home/guest', { all: true });
		expect(withHidden.success).toBe(true);
		expect(withHidden.output).toContain('.brobrc');
		expect(withHidden.output).toContain('./');
		expect(withHidden.output).toContain('../');

		const longHuman = listDirectory('package.json', { long: true, human: true });
		expect(longHuman.success).toBe(true);
		expect(longHuman.output).toContain('package.json');
		expect(longHuman.output).toMatch(/[0-9]+(\.[0-9]+)?[BKM]/);

		expect(listDirectory('missing-file.txt').success).toBe(false);
	});

	it('supports headFile and tailFile including zero line counts and error cases', () => {
		const h3 = headFile('package.json', 3);
		expect(h3.success).toBe(true);
		expect(h3.output.split('\n')).toHaveLength(3);

		const h0 = headFile('package.json', 0);
		expect(h0.success).toBe(true);
		expect(h0.output).toBe('');

		const t2 = tailFile('package.json', 2);
		expect(t2.success).toBe(true);
		expect(t2.output.split('\n')).toHaveLength(2);

		const t0 = tailFile('package.json', 0);
		expect(t0.success).toBe(true);
		expect(t0.output).toBe('');

		expect(headFile('package.json', Number.NaN)).toEqual({ success: true, output: '' });
		expect(tailFile('package.json', Number.NaN)).toEqual({ success: true, output: '' });
		expect(headFile('package.json', Number.POSITIVE_INFINITY)).toEqual({ success: true, output: '' });
		expect(tailFile('package.json', Number.POSITIVE_INFINITY)).toEqual({ success: true, output: '' });

		expect(headFile('src', 5).success).toBe(false);
		expect(tailFile('src', 5).success).toBe(false);
		expect(headFile('missing.txt', 5).success).toBe(false);
		expect(tailFile('missing.txt', 5).success).toBe(false);
	});

	it('renders tree with depth limits, depth 0, dirsOnly mode, file target, and errors', () => {
		const depth0 = tree('src', 0);
		expect(depth0.success).toBe(true);
		expect(depth0.output).toContain('0 directories, 0 files');

		const nanDepth = tree('src', Number.NaN);
		expect(nanDepth.success).toBe(true);
		expect(nanDepth.output).toContain('0 directories, 0 files');

		const negDepth = tree('src', -2);
		expect(negDepth.success).toBe(true);
		expect(negDepth.output).toContain('0 directories, 0 files');

		const dirsOnly = tree('src', 2, { dirsOnly: true });
		expect(dirsOnly.success).toBe(true);
		expect(dirsOnly.output).toContain('components/');
		expect(dirsOnly.output).not.toContain('consts.ts');
		expect(dirsOnly.output).not.toContain('files');

		const singleFile = tree('package.json');
		expect(singleFile.success).toBe(true);
		expect(singleFile.output).toBe('package.json');

		expect(tree('does-not-exist').success).toBe(false);
	});

	it('autocompletes files, directories with trailing slashes, and absolute paths', () => {
		const srcMatches = autocompletePath('sr');
		expect(srcMatches).toContain('src/');

		const libMatches = autocompletePath('src/lib/opt');
		expect(libMatches).toContain('src/lib/opticalLoop.ts');

		const absMatches = autocompletePath('/etc/ho');
		expect(absMatches).toContain('/etc/hostname');

		expect(autocompletePath('~')).toEqual(['~/']);
		expect(autocompletePath('.')).toEqual(['./']);
		expect(autocompletePath('..')).toEqual(['../']);
		expect(autocompletePath('~/sr')).toContain('~/src/');

		const dirList = autocompletePath('src/lib/');
		expect(dirList).toEqual([...dirList].sort((a, b) => a.localeCompare(b)));

		expect(autocompletePath('nonexistent-prefix-xyz')).toEqual([]);
	});
});
