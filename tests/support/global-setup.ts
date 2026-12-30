import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ROOT } from "./site-worker.ts";

const run = promisify(execFile);

// Bundle and migrate once per run
export default async function prepare(): Promise<() => void> {
	const folder = mkdtempSync(join(tmpdir(), "liminal-worker-"));
	const remove = () => rmSync(folder, { recursive: true, force: true });
	const noAssets = join(folder, "no-assets");
	mkdirSync(noAssets);
	const node = (script: string, args: string[]) =>
		run(process.execPath, [join(ROOT, script), ...args], {
			cwd: ROOT,
			env: {
				...process.env,
				WRANGLER_SEND_METRICS: "false",
				// Real keys stay out
				CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
			},
		});
	try {
		await Promise.all([
			node("node_modules/wrangler/bin/wrangler.js", [
				"deploy",
				"--dry-run",
				"--outdir",
				join(folder, "bundle"),
				"--assets",
				noAssets,
			]),
			node("tests/support/prepare-worker.ts", [folder]),
		]);
	} catch (error) {
		remove();
		throw error;
	}
	process.env.E2E_WORKER = folder;
	return remove;
}
