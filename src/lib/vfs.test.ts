import { describe, expect, it } from 'vitest';
import { getNode, grepFile, highlightRawMatch, readFile, resolvePath } from './vfs';

describe('vfs', () => {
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

	it('excludes server API routes and wrangler deploy config from client VFS', () => {
		expect(getNode('/home/guest/portfolio/package.json')).not.toBeNull();
		expect(getNode('/home/guest/portfolio/wrangler.json')).toBeNull();
		expect(getNode('/home/guest/portfolio/src/pages/api/visitor-counter.ts')).toBeNull();
	});

	it('escapes regex metacharacters in grepFile and truncates huge files in readFile', () => {
		const grepRes = grepFile('("astro"', 'package.json');
		expect(grepRes.success).toBe(true);
		const catRes = readFile('/home/guest/portfolio/src/lib/easterEggs.ts');
		expect(catRes.success).toBe(true);
		expect(catRes.output).toContain('[Truncated: showing lines 1–400');
	});
});
