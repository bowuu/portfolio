import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Terminal & Lab Extras invariants', () => {
	const root = process.cwd();
	const terminalSrc = fs.readFileSync(path.join(root, 'src/components/Terminal.astro'), 'utf8');
	const extrasAstro = fs.readFileSync(path.join(root, 'src/components/EasterEggs.astro'), 'utf8');
	const extrasTs = fs.readFileSync(path.join(root, 'src/lib/easterEggs.ts'), 'utf8');

	it('keeps Terminal help commands strictly A-Z in all 4 sections with man/alias coverage', () => {
		const manBlock = terminalSrc.slice(terminalSrc.indexOf('const MAN_PAGES'), terminalSrc.indexOf('function showManPage'));
		const manKeys = [...manBlock.matchAll(/^\t\t\t([a-z0-9]+): `/gm)].map((m) => m[1]);
		const aliasMatch = terminalSrc.match(/const aliasMap: Record<string, string> = \{([\s\S]*?)\};/);
		expect(aliasMatch).not.toBeNull();
		const aliasKeys = [...(aliasMatch?.[1] ?? '').matchAll(/([a-z0-9]+):\s*'([a-z0-9]+)'/g)].map((m) => ({
			alias: m[1],
			target: m[2],
		}));
		for (const { target } of aliasKeys) {
			expect(manKeys, `Alias target '${target}' missing from MAN_PAGES`).toContain(target);
		}
		const aliasSet = new Set(aliasKeys.map((a) => a.alias));

		const helpStart = terminalSrc.indexOf('brobOS 1.0.0(1)-release');
		const helpEnd = terminalSrc.indexOf('Tip: Use Up/Down', helpStart);
		const helpBlock = terminalSrc.slice(helpStart, helpEnd);
		const sections: Array<{ name: string; cmds: string[][] }> = [];
		let cur: { name: string; cmds: string[][] } | null = null;
		for (const line of helpBlock.split(/\r?\n/)) {
			const secMatch = line.match(/term-col">([^<]+)<\/span>\s*<span class="term-col">Description/);
			if (secMatch) {
				cur = { name: secMatch[1], cmds: [] };
				sections.push(cur);
				continue;
			}
			if (cur) {
				const cmdMatches = [...line.matchAll(/term-hl">([a-z]+)<\/span>/g)].map((m) => m[1]);
				if (cmdMatches.length) cur.cmds.push(cmdMatches);
			}
		}

		expect(sections).toHaveLength(4);
		for (const sec of sections) {
			const firsts = sec.cmds.map((c) => c[0]);
			expect(firsts, `Section '${sec.name}' not sorted A-Z`).toEqual([...firsts].sort((a, b) => a.localeCompare(b)));
			for (const grp of sec.cmds) {
				for (const c of grp) {
					expect(manKeys.includes(c) || aliasSet.has(c), `Missing man/alias entry for '${c}'`).toBe(true);
				}
			}
		}

		const cmdArrMatch = terminalSrc.match(/const COMMANDS = \[([\s\S]*?)\];/);
		const allCmds = [...(cmdArrMatch?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
		expect(new Set(allCmds).size).toBe(allCmds.length);
		for (const c of allCmds) {
			expect(manKeys.includes(c) || aliasSet.has(c), `COMMANDS entry '${c}' missing man/alias`).toBe(true);
		}
	});

	it('defines semantic .term-green and .term-yellow styles in Terminal.astro', () => {
		expect(terminalSrc).toContain(':global(.term-green)');
		expect(terminalSrc).toContain(':global(.term-yellow)');
	});

	it('keeps Lab Extras drawer strictly A-Z with 9 items and exact CMO tier 5 readout', () => {
		const drawerStart = extrasAstro.indexOf('id="lab-extras-modal"');
		const drawerEnd = extrasAstro.indexOf('<div class="extras-footer">', drawerStart);
		const drawerHtml = extrasAstro.slice(drawerStart, drawerEnd);
		const items = [...drawerHtml.matchAll(/<strong class="item-name">([^<]+)<\/strong>/g)].map((m) => m[1].trim());
		expect(items).toEqual([
			'3D Cyclone',
			'3D Tilt',
			'8x8 Multiplier',
			'Chief Morale Officer',
			'CRT Degauss',
			'Quantum Tunneling',
			'Thermal Cam',
			'Wafer Sort Map',
			'Zero-G Drop',
		]);
		expect(extrasTs).toContain('Golden Sample: 6.00 GHz (Good Girl! 🐾)');
		expect(extrasTs).toContain('scheduleIdleSuspend');
	});

	it('keeps Lab Extras drawer, Wafer, and Multiplier modals scrollable with pinned headers on short viewports', () => {
		expect(extrasAstro).toMatch(/\.lab-extras-modal\s*\{[\s\S]*?max-height:\s*calc\(100dvh/);
		expect(extrasAstro).toMatch(/\.extras-grid\s*\{[\s\S]*?overflow-y:\s*auto/);
		expect(extrasAstro).toMatch(/\.mult-dialog\s*\{[\s\S]*?overflow:\s*hidden/);
		expect(extrasAstro).toMatch(/\.mult-body\s*\{[\s\S]*?overflow-y:\s*auto/);
		expect(extrasAstro).toMatch(/\.wafer-modal-body\s*\{[\s\S]*?overflow-y:\s*auto/);
		expect(extrasAstro).toContain('@media (max-height: 520px)');
		expect(extrasAstro).toContain('@media (max-height: 520px) and (min-width: 601px)');
		expect(extrasTs).not.toContain("extrasModal.style.display = 'block'");
	});

	it('exposes user-facing Retry control and opaque map loader backdrop in Debug telemetry', () => {
		const debugSrc = fs.readFileSync(path.join(root, 'src/components/Debug.astro'), 'utf8');
		const telemetrySrc = fs.readFileSync(path.join(root, 'src/lib/telemetry.ts'), 'utf8');
		expect(debugSrc).toContain('id="retry-visitor-info-btn"');
		expect(telemetrySrc).toContain("getElementById('retry-visitor-info-btn')");
		expect(telemetrySrc).toContain("retryVisitorBtn.classList.remove('hidden')");
		expect(debugSrc).toMatch(/\.map-applet-loader\s*\{[\s\S]*?rgba\(14,\s*15,\s*18,\s*0\.96\)/);
		expect(debugSrc).toMatch(/\.map-applet-loader\s*\{[\s\S]*?z-index:\s*1000/);
	});
});
