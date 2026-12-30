import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { inspect } from "node:util";
import { Worker } from "node:worker_threads";

export type Ran = { code: number; stdout: string; stderr: string };

type Env = Record<string, string | undefined>;

const LIMIT_MS = 120_000;

const folders: string[] = [];

export function tempFolder(prefix: string): string {
	const folder = mkdtempSync(join(tmpdir(), prefix));
	folders.push(folder);
	return folder;
}

export function removeTempFolders(): void {
	for (const folder of folders.splice(0)) {
		rmSync(folder, { recursive: true, force: true });
	}
}

export function scriptPath(name: string): string {
	return new URL(`../../scripts/${name}`, import.meta.url).pathname;
}

function environment(added: Env): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, ...added };
	for (const name of Object.keys(env)) {
		if (env[name] === undefined) {
			delete env[name];
		}
	}
	return env;
}

export async function runScript(
	script: string,
	args: string[],
	env: Env = {},
): Promise<Ran> {
	const worker = new Worker(script, {
		argv: args,
		env: environment(env),
		execArgv: [],
		stdout: true,
		stderr: true,
	});
	let crash = "";
	worker.on("error", (error) => {
		crash = `${inspect(error)}\n`;
	});
	const exited = new Promise<number>((resolve) => worker.on("exit", resolve));
	let stopped = false;
	// A stopped thread can report 0
	const timer = setTimeout(() => {
		stopped = true;
		void worker.terminate();
	}, LIMIT_MS);
	const [code, stdout, stderr] = await Promise.all([
		exited,
		text(worker.stdout),
		text(worker.stderr),
	]);
	clearTimeout(timer);
	return {
		code: stopped ? 1 : code,
		stdout: stdout,
		stderr: stderr + crash,
	};
}

export function runScriptProcess(
	script: string,
	args: string[],
	env: Env = {},
	cwd: string = process.cwd(),
): Promise<Ran> {
	return new Promise((resolve) => {
		execFile(
			process.execPath,
			[script, ...args],
			{ env: environment(env), timeout: LIMIT_MS, cwd: cwd },
			(error, stdout, stderr) => {
				let code = 0;
				if (error !== null) {
					code = 1;
					if (typeof error.code === "number") {
						code = error.code;
					}
				}
				resolve({ code: code, stdout: stdout, stderr: stderr });
			},
		);
	});
}
