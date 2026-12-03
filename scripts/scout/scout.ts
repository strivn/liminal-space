// Run the scout session
import {
	accessSync,
	appendFileSync,
	constants,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type {
	HookCallback,
	HookJSONOutput,
	Options,
	SDKPermissionDenial,
	SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { errorCode } from "../../shared/narrow.ts";
import { readDigestsText } from "../digests/digests-file.ts";
import { REPO } from "../lib/cli.ts";
import CONSTANTS from "../lib/constants.json" with { type: "json" };
import { feedbackPath } from "../lib/feedback.ts";
import type { Refusal } from "./arxiv/api.ts";
import { readRefusals, refusalRecord } from "./arxiv/api.ts";
import { samplesPart, todaysPicks } from "./plan/jev-samples.ts";
import type { Pool } from "./plan/pool.ts";
import { readPool } from "./plan/pool.ts";

const USAGE = "usage: node scripts/scout/scout.ts --dry-run | --foreground";
const JAKARTA_DATE = new Intl.DateTimeFormat("en-CA", {
	timeZone: CONSTANTS.timeZone,
});
// h23 keeps midnight 00:00
const JAKARTA_TIME = new Intl.DateTimeFormat("en-GB", {
	timeZone: CONSTANTS.timeZone,
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
});
const PASSED_ENV = ["HOME", "PATH", "USER", "TMPDIR", "LANG"];
const TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";
const TOKEN_REMOVED = "[token removed]";
const SDK_MODULE = process.env.SCOUT_SDK || "@anthropic-ai/claude-agent-sdk";
const STOP_GRACE_MS = 4000;
const LINUX_SANDBOX_TOOLS = ["bwrap", "socat"];
type PromptRun = { today: string; scratch: string };

type OptionsRun = {
	repo: string;
	home: string;
	scratch: string;
	env: Record<string, string | undefined>;
};

type RunEnd = { finalMessage: string | null; failure: string | null };

export type Outcome = {
	result: SDKResultMessage | null;
	problem: string | null;
};

export function scoutInstructions(repo: string): string {
	return readFileSync(join(repo, "scripts", "scout", "scout.md"), "utf8");
}

export function scoutPrompt(run: PromptRun): string {
	return (
		`You are the Liminal scout. Today is ${run.today}. ` +
		`Your scratchpad directory is ${run.scratch}: write temporary files, such as items.json, there.`
	);
}

const LEADING_ASSIGNMENT = /^\s*[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/;
const AD_HOC_FLAG = /(?<![\w-])--ad-hoc(?![\w-])/;
const DATE_COMMAND = `TZ=${CONSTANTS.timeZone} date +%F`;

// Refuse risky shell syntax
export function shellSyntaxProblem(command: string): string | null {
	let quote: "none" | "single" | "double" = "none";
	let unquoted = "";
	for (let i = 0; i < command.length; i++) {
		const char = command[i];
		if (char === "\n" || char === "\r") {
			return "a newline";
		}
		if (quote === "single") {
			if (char === "'") {
				quote = "none";
			} else {
				unquoted += char;
			}
			continue;
		}
		if (quote === "double") {
			if (char === '"') {
				quote = "none";
			} else if (char === "$") {
				return '"$" in quotes';
			} else if (char === "`") {
				return "a backquote in quotes";
			} else if (char === "\\") {
				return 'a "\\" in quotes';
			} else {
				unquoted += char;
			}
			continue;
		}
		if (char === "'") {
			quote = "single";
		} else if (char === '"') {
			quote = "double";
		} else if (char === ">" || char === "<") {
			return "a redirect";
		} else if (char === "|") {
			return "a pipe";
		} else if (char === "&") {
			return command[i + 1] === "&" ? '"&&"' : '"&"';
		} else if (char === ";") {
			return '";"';
		} else if (char === "$") {
			return command[i + 1] === "(" ? '"$("' : '"$"';
		} else if (char === "`") {
			return "a backquote";
		} else if (char === "\\" && command[i + 1] === "'") {
			unquoted += "'";
			i += 1;
		} else if (char === "\\") {
			return "a backslash";
		} else if (char === "{" || char === "}" || char === "(" || char === ")") {
			return `"${char}"`;
		} else {
			unquoted += char;
		}
	}
	if (quote !== "none") {
		return "an unbalanced quote";
	}
	if (AD_HOC_FLAG.test(unquoted)) {
		return '"--ad-hoc"';
	}
	// Refuse leading variable assignments
	if (LEADING_ASSIGNMENT.test(command) && command !== DATE_COMMAND) {
		return "a variable assignment";
	}
	return null;
}

export const refuseShellSyntax: HookCallback = async (input) => {
	try {
		if (input.hook_event_name !== "PreToolUse" || input.tool_name !== "Bash") {
			return {};
		}
		const toolInput: unknown = input.tool_input;
		let command: string | null = null;
		if (
			typeof toolInput === "object" &&
			toolInput !== null &&
			"command" in toolInput &&
			typeof toolInput.command === "string"
		) {
			command = toolInput.command;
		}
		let problem = "the Bash call has no command text";
		if (command !== null) {
			const found = shellSyntaxProblem(command);
			if (found === null) {
				return {};
			}
			problem = found;
		}
		return denyBash(problem);
	} catch (error) {
		return denyBash(
			`the shell-syntax check failed: ${errorCode(error) || "error"}`,
		);
	}
};

function denyBash(reason: string): HookJSONOutput {
	return {
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			permissionDecision: "deny",
			permissionDecisionReason: reason,
		},
	};
}

export function scoutOptions(run: OptionsRun): Options {
	const env: Record<string, string> = {};
	for (const name of PASSED_ENV) {
		if (run.env[name] !== undefined) {
			env[name] = run.env[name];
		}
	}
	env.LANG = run.env.LANG || "en_US.UTF-8";
	const token = run.env[TOKEN_ENV];
	if (token) {
		env[TOKEN_ENV] = token;
	}
	env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";
	// 30 minutes for search.ts
	env.BASH_MAX_TIMEOUT_MS = "1800000";
	env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = "1";

	return {
		cwd: run.repo,
		settingSources: ["project"],
		systemPrompt: {
			type: "preset",
			preset: "claude_code",
			append: scoutInstructions(run.repo),
		},
		settings: {
			// Exclude every CLAUDE.md
			claudeMdExcludes: ["**"],
			disableClaudeAiConnectors: true,
			autoMemoryEnabled: false,
			disableAllHooks: true,
			disableBundledSkills: true,
			permissions: {
				// "//" starts an absolute path
				allow: [`Edit(/${run.scratch}/**)`, `Read(/${run.scratch}/**)`],
				// Deny reading the owner's marks
				deny: [
					"Bash(cd *)",
					`Read(/${join(run.repo, "site", "digests.read.json")})`,
					`Read(/${join(run.repo, "site", "digests.standouts.json")})`,
					`Read(/${resolve(feedbackPath())})`,
					"Read(//proc/**)",
				],
			},
		},
		// Check syntax before allow list
		hooks: { PreToolUse: [{ matcher: "Bash", hooks: [refuseShellSyntax] }] },
		additionalDirectories: [run.scratch],
		strictMcpConfig: true,
		mcpServers: {},
		plugins: [],
		permissionMode: "dontAsk",
		model: "opus",
		effort: "medium",
		env: env,
	};
}

function parseArgs(args: string[]) {
	if (args.length === 1 && args[0] === "--dry-run") {
		return "dry-run";
	}
	if (args.length === 1 && args[0] === "--foreground") {
		return "foreground";
	}
	console.error(USAGE);
	process.exit(1);
}

function withoutToken(text: string) {
	const token = process.env[TOKEN_ENV];
	if (!token) {
		return text;
	}
	return text.replaceAll(token, TOKEN_REMOVED);
}

function refuseWrappedToken() {
	const token = process.env[TOKEN_ENV];
	if (token && (token.includes("\n") || token.includes("\r"))) {
		console.error(`scout.ts: ${TOKEN_ENV} must be one line`);
		process.exit(1);
	}
}

export function missingSandboxTools(
	platform: NodeJS.Platform,
	path: string | undefined,
): string[] {
	if (platform !== "linux") {
		return [];
	}
	const folders = (path ?? "").split(delimiter).filter((folder) => folder);
	return LINUX_SANDBOX_TOOLS.filter(
		(tool) => !folders.some((folder) => isExecutable(join(folder, tool))),
	);
}

function isExecutable(file: string) {
	try {
		accessSync(file, constants.X_OK);
		return statSync(file).isFile();
	} catch {
		return false;
	}
}

function refuseMissingSandbox() {
	const missing = missingSandboxTools(process.platform, process.env.PATH);
	if (missing.length > 0) {
		console.error(
			`scout.ts: Claude Code's sandbox needs ${LINUX_SANDBOX_TOOLS.join(" and ")} on PATH; missing: ${missing.join(", ")}`,
		);
		process.exit(1);
	}
}

function jakartaTime(date: Date) {
	return `${JAKARTA_DATE.format(date)} ${JAKARTA_TIME.format(date)}`;
}

async function runSession(prompt: string, options: Options) {
	const outcome: Outcome = { result: null, problem: null };
	try {
		const sdk: {
			query: typeof import("@anthropic-ai/claude-agent-sdk").query;
		} = await import(SDK_MODULE);
		for await (const message of sdk.query({
			prompt: prompt,
			options: options,
		})) {
			if (message.type === "result") {
				outcome.result = message;
			}
		}
	} catch (error) {
		if (error instanceof Error) {
			outcome.problem = error.message;
		}
	}
	return outcome;
}

function whatFailed(outcome: Outcome) {
	const problems: string[] = [];
	const result = outcome.result;
	if (result === null && !outcome.problem) {
		problems.push("the session ended without a final result");
	}
	if (result !== null && result.subtype !== "success") {
		let message = `the session stopped early (${result.subtype})`;
		if (result.errors && result.errors.length > 0) {
			message += `: ${result.errors.join("; ")}`;
		}
		problems.push(message);
	}
	if (result !== null && result.subtype === "success" && result.is_error) {
		problems.push(`the session ended on an error: ${result.result}`);
	}
	if (outcome.problem) {
		problems.push(outcome.problem);
	}
	if (problems.length === 0) {
		return null;
	}
	return problems.join("; ");
}

function refusedLine(denial: SDKPermissionDenial) {
	const input = denial.tool_input || {};
	let what = JSON.stringify(input);
	if (typeof input.command === "string") {
		what = input.command;
	} else if (typeof input.file_path === "string") {
		what = input.file_path;
	} else if (typeof input.url === "string") {
		what = input.url;
	}
	what = what.replace(/\s+/g, " ");
	// Code points, not UTF-16 units
	const characters = Array.from(what);
	if (characters.length > 200) {
		what = `${characters.slice(0, 200).join("")}…`;
	}
	return `- ${denial.tool_name}: ${what}`;
}

function finalMessage(outcome: Outcome) {
	const result = outcome.result;
	if (result && "result" in result && result.result) {
		return result.result.trimEnd();
	}
	return null;
}

export function logSection(
	started: Date,
	ended: Date,
	outcome: Outcome,
	failure: string | null,
): string {
	const result = outcome.result;
	const lines = [`## Run started ${JAKARTA_TIME.format(started)}`, ""];
	lines.push(`- Started: ${jakartaTime(started)} (Asia/Jakarta)`);
	lines.push(`- Ended: ${jakartaTime(ended)} (Asia/Jakarta)`);
	if (failure) {
		lines.push(`- Outcome: failed, ${failure}`);
	} else {
		lines.push("- Outcome: success");
	}
	if (result) {
		lines.push(`- Cost: $${result.total_cost_usd.toFixed(2)}`);
		lines.push(`- Turns: ${result.num_turns}`);
	} else {
		lines.push("- Cost and turns: unknown, the session gave no result");
	}
	lines.push("", "### Final message", "");
	lines.push(finalMessage(outcome) || "(none)");
	lines.push("", "### Refused by the allow list", "");
	let denials: SDKPermissionDenial[] = [];
	if (result && result.permission_denials) {
		denials = result.permission_denials;
	}
	if (denials.length === 0) {
		lines.push("(none)");
	}
	for (const denial of denials) {
		lines.push(refusedLine(denial));
	}
	return `${lines.join("\n")}\n`;
}

export type RunSources = {
	refusals: string;
	pool: Pool;
	interests: string;
	digests: string;
};

function refusalsPart(refusals: Refusal[]) {
	const lines = ["### arXiv refusals", ""];
	if (refusals.length === 0) {
		lines.push("arXiv refused no request.");
	} else if (refusals.length === 1) {
		lines.push("arXiv refused 1 request:");
	} else {
		lines.push(`arXiv refused ${refusals.length} requests:`);
	}
	for (const refusal of refusals) {
		lines.push(
			`- ${jakartaTime(new Date(refusal.time))}, ${refusal.service}, HTTP ${refusal.status}, ${refusal.path}`,
		);
	}
	return `${lines.join("\n")}\n`;
}

function reasonOf(error: unknown) {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

function samplesOf(sources: RunSources, today: string) {
	try {
		const interests = readFileSync(sources.interests, "utf8");
		const picked = todaysPicks(readDigestsText(sources.digests), today);
		return samplesPart(sources.pool, interests, picked, today);
	} catch (error) {
		return `### Jev samples\n\nNo samples: ${reasonOf(error)}.\n`;
	}
}

export function logRun(
	repo: string,
	today: string,
	section: string,
	sources: RunSources,
): void {
	let refusals: string;
	try {
		refusals = refusalsPart(readRefusals(sources.refusals));
	} catch (error) {
		refusals = `### arXiv refusals\n\nThe refusal record can't be read: ${reasonOf(error)}.\n`;
	}
	writeLog(
		repo,
		today,
		`${section}\n${samplesOf(sources, today)}\n${refusals}`,
	);
	try {
		rmSync(sources.refusals, { force: true });
	} catch (error) {
		console.error(
			`scout.ts: can't remove the refusal record ${sources.refusals} (${errorCode(error)})`,
		);
	}
}

function writeLog(repo: string, today: string, section: string) {
	const folder = join(repo, ".scout-logs");
	const file = join(folder, `${today}.md`);
	try {
		mkdirSync(folder, { recursive: true });
		let separator = "";
		if (existsSync(file)) {
			separator = "\n";
		}
		appendFileSync(file, withoutToken(separator + section));
	} catch (error) {
		// exitCode lets output finish
		console.error(
			`scout.ts: can't write the log ${file} (${errorCode(error)})`,
		);
		process.exitCode = 1;
	}
}

async function main(args: string[]) {
	const mode = parseArgs(args);
	refuseWrappedToken();
	if (mode === "foreground") {
		refuseMissingSandbox();
	}

	const today = JAKARTA_DATE.format(new Date());

	// Resolve symlinks for allow rules
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), "liminal-scout-")));
	const prompt = scoutPrompt({ today: today, scratch: scratch });
	const options = scoutOptions({
		repo: REPO,
		home: homedir(),
		scratch: scratch,
		env: process.env,
	});

	if (mode === "dry-run") {
		// Functions print by name
		console.log(
			withoutToken(
				JSON.stringify(
					{ prompt: prompt, options: options },
					(_key, value: unknown) => {
						if (typeof value === "function") {
							return value.name;
						}
						return value;
					},
					2,
				),
			),
		);
		return;
	}

	await runInProcess(REPO, today, scratch, prompt, options);
}

export function stderrFailure(
	outcome: Outcome,
	failure: string,
	today: string,
): string {
	const result = outcome.result;
	if (result === null || result.total_cost_usd === 0) {
		return failure;
	}
	const where = `(details in .scout-logs/${today}.md)`;
	if (result.subtype !== "success") {
		return `the session stopped early (${result.subtype}) ${where}`;
	}
	if (result.is_error) {
		return `the session ended on an error ${where}`;
	}
	return failure;
}

function printRunEnd(end: RunEnd) {
	if (end.finalMessage !== null) {
		console.log(withoutToken(end.finalMessage));
	}
	if (end.failure !== null) {
		console.error(withoutToken(`scout.ts: the run failed: ${end.failure}`));
	}
}

async function runInProcess(
	repo: string,
	today: string,
	scratch: string,
	prompt: string,
	options: Options,
): Promise<void> {
	const started = new Date();

	let finished = false;
	function finish(outcome: Outcome, failure: string | null) {
		if (finished) {
			return;
		}
		finished = true;
		logRun(repo, today, logSection(started, new Date(), outcome, failure), {
			refusals: refusalRecord(),
			pool: readPool(),
			interests: join(repo, "interests.md"),
			digests: join(repo, "site", "digests.js"),
		});
		rmSync(scratch, { recursive: true, force: true });
	}

	// Signals abort, then force exit
	const controller = new AbortController();
	let stoppedBy: string | null = null;
	function stop(signal: NodeJS.Signals) {
		if (stoppedBy) {
			return;
		}
		stoppedBy = signal;
		controller.abort();
		const timer = setTimeout(() => {
			const failure = `the run was stopped (${signal}); the session didn't end in time`;
			finish({ result: null, problem: null }, failure);
			printRunEnd({ finalMessage: null, failure: failure });
			process.exit(1);
		}, STOP_GRACE_MS);
		timer.unref();
	}
	process.on("SIGTERM", stop);
	process.on("SIGINT", stop);

	const outcome = await runSession(prompt, {
		...options,
		abortController: controller,
	});
	let failure = whatFailed(outcome);
	if (stoppedBy) {
		failure = `the run was stopped (${stoppedBy})`;
	}
	finish(outcome, failure);
	let shownFailure: string | null = null;
	if (stoppedBy) {
		shownFailure = failure;
	} else if (failure !== null) {
		shownFailure = stderrFailure(outcome, failure, today);
	}
	printRunEnd({ finalMessage: finalMessage(outcome), failure: shownFailure });
	if (stoppedBy) {
		process.exit(1);
	}
	if (failure) {
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
