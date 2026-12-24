import { execSync } from 'node:child_process';

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const skipPush = args.has('--skip-push');

function run(cmd, options = {}) {
	return execSync(cmd, { stdio: 'inherit', ...options });
}

try {
	console.log('Checking git branch & working tree cleanliness...');
	const currentBranch = execSync('git branch --show-current', { encoding: 'utf-8' }).trim();
	if (currentBranch !== 'main') {
		console.error(`\n[DEPLOY ERROR] Must deploy from 'main' branch (currently on '${currentBranch || 'detached HEAD'}').\n`);
		process.exit(1);
	}
	const status = execSync('git status --porcelain', { encoding: 'utf-8' }).trim();

	if (status) {
		console.error('\n[DEPLOY ERROR] Cannot deploy with uncommitted changes!');
		console.error('The following files have uncommitted modifications:\n');
		console.error(status.split(/\r?\n/).map(l => '   ' + l).join('\n'));
		console.error('\nPlease commit your changes before deploying:');
		console.error('   1. git add <files>');
		console.error('   2. git commit -m "your descriptive commit message"');
		console.error('\nThis guarantees the build hash, timestamp, and footer commit link on brob.uk');
		console.error('always match the verified code in your GitHub repository.\n');
		process.exit(1);
	}

	console.log('Checking origin/main synchronization...');
	try {
		execSync('git fetch origin main', { stdio: 'pipe' });
		const counts = execSync('git rev-list --left-right --count origin/main...HEAD', { encoding: 'utf-8' }).trim();
		const [behind] = counts.split(/\s+/).map(Number);
		if (behind > 0) {
			console.error(`\n[DEPLOY ERROR] Local 'main' is behind 'origin/main' by ${behind} commit(s). Run 'git pull --rebase' first.\n`);
			process.exit(1);
		}
	} catch {
		console.warn('[DEPLOY WARN] Could not verify origin/main sync (continuing offline check).');
	}

	console.log('Running pre-deploy verification suite (tests, build, typecheck, dry-run)...');
	run('npm run check');

	if (dryRun) {
		console.log('\nDry run complete. Skipping deploy and git push.');
		process.exit(0);
	}

	console.log('Reminder: confirm any new D1 migrations in migrations/ and required secrets (e.g. VISITOR_SALT) are applied.');
	console.log('Deploying with Wrangler...');
	run('npm exec -- wrangler deploy');

	if (!skipPush) {
		console.log('Pushing verified commit to origin main...');
		run('git push origin main');
	}

	console.log('\nDeployment successful! Live footer commit hash is in sync with GitHub.');
} catch (err) {
	console.error(`\n[DEPLOY ERROR] ${err instanceof Error ? err.message : String(err)}`);
	console.error('If Wrangler deployed before git push failed, re-run `git push origin main` to keep GitHub in sync.');
	process.exit(1);
}
