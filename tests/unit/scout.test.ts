import assert from "node:assert/strict";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
	Options,
	PreToolUseHookInput,
	SDKPermissionDenial,
	SDKResultError,
	SDKResultSuccess,
} from "@anthropic-ai/claude-agent-sdk";
import { afterAll, test } from "vitest";
import { recordRefusal } from "../../scripts/scout/arxiv/api.ts";
import {
	logRun,
	logSection,
	missingSandboxTools,
	refuseShellSyntax,
	scoutOptions,
	scoutPrompt,
	shellSyntaxProblem,
	stderrFailure,
} from "../../scripts/scout/scout.ts";
import {
	bashAllowRules,
	commandLinesIn,
	filledIn,
	ruleMatches,
} from "../support/allow-list-readers.ts";
import {
	removeTempFolders,
	runScriptProcess,
	scriptPath,
	tempFolder,
} from "../support/run-script.ts";
import { jobOf, stepOf, workflowText } from "../support/workflow.ts";

const INSTRUCTIONS = "# The Liminal scout\n\nUnit-test instructions.\n";
const REPOS = mkdtempSync(join(tmpdir(), "liminal-unit-scout-repos-"));
afterAll(() => {
	rmSync(REPOS, { recursive: true, force: true });
});
function makeRepo(name: string): string {
	const repo = join(REPOS, name);
	mkdirSync(join(repo, "scripts", "scout"), { recursive: true });
	writeFileSync(join(repo, "scripts", "scout", "scout.md"), INSTRUCTIONS);
	return repo;
}
const REPO = makeRepo("liminal-space");
const HOME = "/Users/ada";
const SCRATCH = "/private/var/folders/xy/T/liminal-scout-AbC123";

const CACHE = "/Users/ada/liminal-cache";
process.env.LIMINAL_CACHE = CACHE;

// Rule syntax: // is absolute
const DENY = [
	"Bash(cd *)",
	`Read(/${REPO}/site/digests.read.json)`,
	`Read(/${REPO}/site/digests.standouts.json)`,
	"Read(//Users/ada/liminal-cache/feedback.json)",
	"Read(//proc/**)",
];

const ENV = {
	HOME: "/Users/ada",
	PATH: "/opt/homebrew/bin:/usr/bin:/bin",
	USER: "ada",
	TMPDIR: "/var/folders/xy/T/",
	LANG: "en_GB.UTF-8",
	ANTHROPIC_API_KEY: "unit-test-api-key-1f7c",
	CLAUDE_CODE_PLUGIN_DIRS: "/Users/ada/.claude/mods/status-band",
	SECRET_TOKEN: "unit-test-secret-token-6b0d",
};

const RUN = { repo: REPO, home: HOME, scratch: SCRATCH, env: ENV };

function permissionsOf(options: Options) {
	const settings = options.settings;
	assert.ok(typeof settings === "object", "the options hold a settings object");
	assert.ok(
		settings.permissions !== undefined,
		"the settings hold permissions",
	);
	return settings.permissions;
}

test("security, privacy: The scout's options hold exactly these settings, folders, instructions and environment variables, and no other key", () => {
	const options = scoutOptions(RUN);

	assert.deepEqual(options, {
		cwd: REPO,
		settingSources: ["project"],
		systemPrompt: {
			type: "preset",
			preset: "claude_code",
			append: INSTRUCTIONS,
		},
		settings: {
			claudeMdExcludes: ["**"],
			disableClaudeAiConnectors: true,
			autoMemoryEnabled: false,
			disableAllHooks: true,
			disableBundledSkills: true,
			permissions: {
				allow: [
					"Edit(//private/var/folders/xy/T/liminal-scout-AbC123/**)",
					"Read(//private/var/folders/xy/T/liminal-scout-AbC123/**)",
				],
				deny: DENY,
			},
		},
		hooks: { PreToolUse: [{ matcher: "Bash", hooks: [refuseShellSyntax] }] },
		additionalDirectories: ["/private/var/folders/xy/T/liminal-scout-AbC123"],
		strictMcpConfig: true,
		mcpServers: {},
		plugins: [],
		permissionMode: "dontAsk",
		model: options.model,
		effort: options.effort,
		env: {
			HOME: "/Users/ada",
			PATH: "/opt/homebrew/bin:/usr/bin:/bin",
			USER: "ada",
			TMPDIR: "/var/folders/xy/T/",
			LANG: "en_GB.UTF-8",
			CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
			BASH_MAX_TIMEOUT_MS: "1800000",
			CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
		},
	});
});

test("LANG is en_US.UTF-8 when the environment has none", () => {
	const env = { ...ENV, LANG: undefined };

	assert.equal(scoutOptions({ ...RUN, env }).env?.LANG, "en_US.UTF-8");
});

test("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS is 1 even when the environment sets it to 0", () => {
	const env = { ...ENV, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0" };
	const options = scoutOptions({ ...RUN, env });

	assert.equal(options.env?.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, "1");
});

test("Each run's options name its own scratch folder", () => {
	const scratch = "/var/folders/xy/T/liminal-scout-two222";
	const options = scoutOptions({ ...RUN, scratch });

	assert.deepEqual(options.additionalDirectories, [scratch]);
	assert.deepEqual(permissionsOf(options).allow, [
		`Edit(/${scratch}/**)`,
		`Read(/${scratch}/**)`,
	]);
});

test("security: Reading feedback.json is denied in the LIMINAL_CACHE folder, and a relative LIMINAL_CACHE is made absolute", () => {
	try {
		process.env.LIMINAL_CACHE = "/srv/cache with space";
		assert.ok(
			permissionsOf(scoutOptions(RUN)).deny?.includes(
				"Read(//srv/cache with space/feedback.json)",
			),
			"the deny names feedback.json in an absolute LIMINAL_CACHE",
		);
		process.env.LIMINAL_CACHE = "relative-cache";
		const relative = permissionsOf(scoutOptions(RUN)).deny || [];
		assert.ok(
			relative.includes(
				`Read(/${join(process.cwd(), "relative-cache", "feedback.json")})`,
			),
			`the deny names feedback.json by its absolute path; the rules were ${JSON.stringify(relative)}`,
		);
	} finally {
		process.env.LIMINAL_CACHE = CACHE;
	}
});

const ASSIGNMENTS = [
	"NODE_OPTIONS=--require=/tmp/x.js node scripts/digests/digests.ts status site/digests.js",
	"LIMINAL_ALLOW_LOCAL=127.0.0.1:80 node scripts/scout/web/fulltext.ts http://127.0.0.1/ /tmp/out",
	"ARXIV_API=https://example.com node scripts/scout/arxiv/arxiv.ts --append site/digests.js 2507.11473",
	"TZ=UTC date +%F",
	"A=1 B=2 node scripts/digests/digests.ts status site/digests.js",
	"  NODE_OPTIONS=x node scripts/digests/digests.ts status site/digests.js",
	"NODE_OPTIONS+=x node scripts/digests/digests.ts status site/digests.js",
	"a[0]=1 node scripts/digests/digests.ts status site/digests.js",
	"NODE_OPTIONS= node scripts/digests/digests.ts status site/digests.js",
	"TZ=Asia/Jakarta date +%F -u",
	"TZ=Asia/Jakarta  date +%F",
];

const REFUSED: [string, string][] = [
	[
		"a redirect",
		"node scripts/digests/digests.ts status site/digests.js > out.txt",
	],
	[
		"a redirect",
		"node scripts/digests/digests.ts status site/digests.js >> site/digests.js",
	],
	["a redirect", "node scripts/digests/digests.ts status site/digests.js 2>&1"],
	[
		"a redirect",
		"node scripts/digests/digests.ts status site/digests.js < interests.md",
	],
	["a pipe", "node scripts/digests/digests.ts status site/digests.js | tee x"],
	['"&&"', "node scripts/digests/digests.ts status site/digests.js && echo hi"],
	['";"', "node scripts/digests/digests.ts status site/digests.js ; echo hi"],
	['"&"', "node scripts/digests/digests.ts status site/digests.js &"],
	['"$("', "node scripts/scout/arxiv/first-page.ts $(echo 2507.11473)"],
	["a backquote", "node scripts/scout/arxiv/first-page.ts `echo 2507.11473`"],
	[
		'"$" in quotes',
		'node scripts/scout/web/describe.ts site/digests.js "$HOME"',
	],
	[
		"an unbalanced quote",
		"node scripts/scout/web/describe.ts site/digests.js 'https://example.com/a",
	],
	['"{"', "{ node scripts/digests/digests.ts status site/digests.js; }"],
	['"("', "(node scripts/digests/digests.ts status site/digests.js)"],
	["a backslash", "node scripts/digests/digests.ts status site\\/digests.js"],
	[
		"a newline",
		"node scripts/digests/digests.ts status site/digests.js\necho hi",
	],
	[
		"a newline",
		"node scripts/digests/digests.ts status site/digests.js\recho hi",
	],
	[
		'a "\\" in quotes',
		'node scripts/scout/web/describe.ts site/digests.js "https://example.com/a\\b"',
	],
];

const AD_HOC = [
	"node scripts/digests/digests.ts add site/digests.js items.json --ad-hoc",
	"node scripts/scout/arxiv/arxiv.ts --append site/digests.js --ad-hoc -- 2507.11473",
	"node scripts/scout/proceedings/proceedings.ts --append site/digests.js --crossref '--ad-hoc' -- 10.1/x",
	'node scripts/scout/web/paper.ts --append site/digests.js "--ad-hoc" claim.json',
	"node scripts/digests/digests.ts add site/digests.js items.json --ad''-hoc",
	'node scripts/digests/digests.ts add site/digests.js items.json --ad""-hoc',
	"node scripts/digests/digests.ts add site/digests.js items.json -'-ad-hoc'",
	"node scripts/digests/digests.ts add site/digests.js items.json --ad-ho'c'",
];

const INERT = [
	"TZ=Asia/Jakarta date +%F",
	"node scripts/scout/web/describe.ts site/digests.js --summary 'https://example.com/a' 'x=1 holds'",
	"node scripts/scout/arxiv/first-page.ts 2507.11473 x=1",
	"node scripts/scout/web/fulltext.ts 'https://example.com/x?y=1' /tmp/liminal-scout-abc",
	"node scripts/scout/web/describe.ts site/digests.js 'https://example.com/a?b=1&c=2'",
	"node scripts/scout/web/describe.ts site/digests.js --summary 'https://example.com/a' 'A sentence (with brackets); a $5 figure.'",
	"node scripts/scout/web/describe.ts site/digests.js --summary 'https://example.com/a' 'The brain'\\''s map of time.'",
	"node scripts/scout/web/fulltext.ts 'https://example.com/x?y=1&z=2' /tmp/liminal-scout-abc",
	'node scripts/scout/web/describe.ts site/digests.js "https://example.com/a?b=1&c=2"',
	'node scripts/scout/arxiv/arxiv.ts --append site/digests.js --venue "FAccT 2026" --venue-source https://example.com/list 2507.11473',
	"node scripts/scout/arxiv/arxiv.ts --append site/digests.js -- 2507.11473",
];

test.each([
	...REFUSED,
	...ASSIGNMENTS.map((command) => ["a variable assignment", command]),
	...AD_HOC.map((command) => ['"--ad-hoc"', command]),
])("security: A command with %s is refused, naming it: %s", (what, command) => {
	assert.equal(shellSyntaxProblem(command as string), what);
});

test.each(INERT)(
	"security: A command whose quotes and = signs are inert passes the shell-syntax check: %s",
	(command) => {
		assert.equal(shellSyntaxProblem(command), null);
	},
);

const SCOUT_MD = new URL("../../scripts/scout/scout.md", import.meta.url);

test("Every command scripts/scout/scout.md names is on the allow list and passes the shell-syntax check", () => {
	const instructions = readFileSync(SCOUT_MD, "utf8");
	const commands = commandLinesIn(instructions.split("\n")).map((command) =>
		filledIn(command, "site/digests.js", SCRATCH),
	);
	assert.ok(commands.length > 12, `found only:\n${commands.join("\n")}`);

	const refused = commands
		.map((command) => ({ command, problem: shellSyntaxProblem(command) }))
		.filter((checked) => checked.problem !== null);
	assert.deepEqual(refused, [], "commands the shell-syntax check refuses");
	const rules = bashAllowRules();
	const unmatched = commands.filter(
		(command) => !rules.some((rule) => ruleMatches(rule, command)),
	);
	assert.deepEqual(unmatched, [], "commands no Bash rule allows");
});

test.each([
	["TZ=Asia/Jakarta date +%F", true],
	["TZ=Asia/Jakarta date -f /proc/self/environ", false],
	["TZ=Asia/Jakarta date +%F -f /proc/self/environ", false],
])(
	'security: The allow list takes the date command with "+%F" alone: %s',
	(command, allowed) => {
		const rules = bashAllowRules();
		assert.equal(
			rules.some((rule) => ruleMatches(rule, command)),
			allowed,
		);
	},
);

test("The prompt gives the scout's role, the day and the scratch folder", () => {
	assert.equal(
		scoutPrompt({ today: "2027-01-31", scratch: SCRATCH }),
		"You are the Liminal scout. Today is 2027-01-31. Your scratchpad directory is " +
			`${SCRATCH}: write temporary files, such as items.json, there.`,
	);
});

async function hookAnswer(toolName: string, toolInput: unknown) {
	const input: PreToolUseHookInput = {
		hook_event_name: "PreToolUse",
		tool_name: toolName,
		tool_input: toolInput,
		tool_use_id: "toolu_01UnitTestShellSyntax0001",
		session_id: "8f14e45f-ceea-467f-a8e9-2a1c3b5d7e90",
		transcript_path: "/Users/ada/.claude/projects/liminal-space/8f14.jsonl",
		cwd: REPO,
	};
	return refuseShellSyntax(input, input.tool_use_id, {
		signal: new AbortController().signal,
	});
}

test.each([
	["with shell syntax", { command: "date > out.txt" }, /redirect/],
	["without command text", { description: "hm" }, /./],
])(
	"security: A Bash call %s is denied with the reason",
	async (_what, input, reason) => {
		const answer = await hookAnswer("Bash", input);

		assert.ok("hookSpecificOutput" in answer);
		const output = answer.hookSpecificOutput;
		assert.ok(output?.hookEventName === "PreToolUse");
		assert.equal(output.permissionDecision, "deny");
		assert.match(output.permissionDecisionReason ?? "", reason);
	},
);

test.each([
	[
		"Bash",
		{ command: "node scripts/digests/digests.ts status site/digests.js" },
	],
	["Read", { file_path: "/Users/ada/liminal-space/interests.md" }],
	["WebFetch", { url: "https://example.com/", prompt: "a > b" }],
])(
	"The shell-syntax check leaves a %s call without shell syntax to the allow list",
	async (tool, input) => {
		assert.deepEqual(await hookAnswer(tool, input), {});
	},
);

const STARTED = new Date("2026-10-06T00:30:00.000Z");
const ENDED = new Date("2026-10-06T00:52:10.000Z");
const SESSION_ID = "8f14e45f-ceea-467f-a8e9-2a1c3b5d7e90";
const FINAL_FIRST_LINE =
	"paper · Attention Is All You Need · https://arxiv.org/abs/1706.03762";
const FINAL_LAST_LINE =
	"news · A headline from the stand-in · https://example.org/news/1";
const FINAL_MESSAGE = `${FINAL_FIRST_LINE}\n${FINAL_LAST_LINE}`;
const FINAL_HEADING = "### Final message";
const REFUSED_HEADING = "### Refused by the allow list";

function finalResult(denials: SDKPermissionDenial[]): SDKResultSuccess {
	return {
		type: "result",
		subtype: "success",
		is_error: false,
		result: FINAL_MESSAGE,
		total_cost_usd: 1.25,
		num_turns: 42,
		session_id: SESSION_ID,
		permission_denials: denials,
	} as SDKResultSuccess;
}

function logOf(result: SDKResultSuccess | null, failure: string | null = null) {
	return logSection(STARTED, ENDED, { result: result, problem: null }, failure);
}

function refusedPart(section: string): string[] {
	const parts = section.split(`${REFUSED_HEADING}\n`);
	assert.equal(parts.length, 2, `the heading appears once:\n${section}`);
	return (parts[1] ?? "").trim().split("\n");
}

function refusedLines(calls: [string, Record<string, unknown>][]): string[] {
	const denials = calls.map(([tool, input], n) => ({
		tool_name: tool,
		tool_use_id: `toolu_${n}`,
		tool_input: input,
	}));
	return refusedPart(logOf(finalResult(denials)));
}

test('The run\'s log lists the refused tool calls under "Refused by the allow list", one line each, in order', () => {
	assert.deepEqual(
		refusedLines([
			["Write", { file_path: "/Users/ada/.zshrc", content: "alias x=y\n" }],
			[
				"Bash",
				{
					command: "curl -s https://example.org/feed.xml",
					description: "Fetch the feed",
				},
			],
			[
				"WebSearch",
				{
					query: "agent memory benchmark",
					allowed_domains: ["example.org"],
				},
			],
			[
				"WebFetch",
				{
					url: "https://example.org/news/2",
					prompt: "Give the title and date",
				},
			],
		]),
		[
			"- Write: /Users/ada/.zshrc",
			"- Bash: curl -s https://example.org/feed.xml",
			'- WebSearch: {"query":"agent memory benchmark","allowed_domains":["example.org"]}',
			"- WebFetch: https://example.org/news/2",
		],
	);
});

test("The run's log holds the cost and the final message, then the refused tool calls, and no line to reopen the session", () => {
	const section = logOf(finalResult([]));

	const [before = ""] = section.split(REFUSED_HEADING);
	assert.ok(before.includes(`${FINAL_HEADING}\n\n${FINAL_MESSAGE}\n`), section);
	assert.ok(section.includes("1.25"), section);
	assert.doesNotMatch(section, /^Reopen/m);
});

test("The run's log shows a refused call by its command, else its file path, else its URL", () => {
	assert.deepEqual(
		refusedLines([
			["Probe", { command: "ls -la", file_path: "/etc/hosts" }],
			["Probe", { command: ["ls", "-la"], file_path: "/etc/hosts" }],
			["Probe", { file_path: "/etc/hosts", url: "https://a.test/" }],
			["Probe", { file_path: 7, url: "https://example.org/b" }],
		]),
		[
			"- Probe: ls -la",
			"- Probe: /etc/hosts",
			"- Probe: /etc/hosts",
			"- Probe: https://example.org/b",
		],
	);
});

test.each([
	[
		"turns each stretch of spaces, tabs and line breaks into one space",
		'for id in 2510.01234; do\n  grep  -c\t"date"   "$id"\ndone',
		'for id in 2510.01234; do grep -c "date" "$id" done',
	],
	[
		"keeps a call of 200 characters whole",
		`echo ${"a".repeat(195)}`,
		`echo ${"a".repeat(195)}`,
	],
	[
		'cuts a longer one to 200 and adds "…"',
		`echo ${"a".repeat(196)}`,
		`echo ${"a".repeat(195)}…`,
	],
	[
		"collapses the spaces before cutting",
		`echo${" ".repeat(250)}hi`,
		"echo hi",
	],
])("The run's log %s in a refused call", (_what, command, shown) => {
	assert.deepEqual(refusedLines([["Bash", { command }]]), [`- Bash: ${shown}`]);
});

test('The run\'s log reads "(none)" under "Refused by the allow list" when permission_denials is empty or missing, or the run has no result, whose failure it names', () => {
	const failure = "Error: getaddrinfo ENOTFOUND api.anthropic.com";
	const withoutField = finalResult([]);
	// tsc refuses delete
	Reflect.deleteProperty(withoutField, "permission_denials");
	const failed = logOf(null, failure);

	assert.ok(failed.includes(failure), failed);
	for (const section of [logOf(finalResult([])), logOf(withoutField), failed]) {
		assert.deepEqual(refusedPart(section), ["(none)"]);
	}
});

test("An arXiv request that was refused is listed in the next run's log only, and then cleared", () => {
	const folder = mkdtempSync(join(tmpdir(), "liminal-unit-log-run-"));
	try {
		const refusals = join(folder, "liminal-arxiv-pacing", "refusals");
		const interests = join(folder, "interests.md");
		writeFileSync(
			interests,
			"## Topics\n1. Risks of AI (weight 1.00): x\n\nA paper on none of these topics has weight 0.75.\n",
		);
		const sources = {
			refusals: refusals,
			pool: {},
			interests: interests,
			digests: join(folder, "digests.js"),
		};
		recordRefusal(refusals, {
			time: "2026-11-01T22:09:00.000Z",
			service: "arXiv API",
			status: 429,
			path: "/api/query",
		});
		const ended = new Date("2026-11-01T22:30:00.000Z");
		const outcome = { result: null, problem: null };
		for (let run = 0; run < 2; run += 1) {
			logRun(
				folder,
				"2026-11-02",
				logSection(ended, ended, outcome, null),
				sources,
			);
		}

		const log = readFileSync(
			join(folder, ".scout-logs", "2026-11-02.md"),
			"utf8",
		);
		const parts = log.split("### arXiv refusals\n\n").slice(1);
		assert.equal(parts.length, 2, `two runs' sections:\n${log}`);
		assert.match(
			parts[0] as string,
			/^arXiv refused 1 request:\n- 2026-11-02 05:09:00, arXiv API, HTTP 429, \/api\/query\n/,
		);
		assert.match(parts[1] as string, /^arXiv refused no request\.\n/);
		assert.equal(existsSync(refusals), false, "the refusal record is gone");
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});

const TODAY = "2026-11-05";
const SECRET_LINE = "SECRET-LINE: a sentence quoted from a page the scout read";
const DETAILS = "(details in .scout-logs/2026-11-05.md)";
const ANSWERED = { ...finalResult([]), is_error: true } as SDKResultSuccess;
const NOT_LOGGED_IN = "the session ended on an error: Not logged in";

function stopped(subtype: SDKResultError["subtype"]): SDKResultError {
	return { ...ANSWERED, subtype, errors: [SECRET_LINE] } as SDKResultError;
}

test.each([
	[
		"the session ended on an error",
		{ result: { ...ANSWERED, result: SECRET_LINE }, problem: null },
	],
	[
		"the session stopped early (error_max_turns)",
		{ result: stopped("error_max_turns"), problem: null },
	],
	[
		"the session stopped early (error_during_execution)",
		{ result: stopped("error_during_execution"), problem: SECRET_LINE },
	],
])("privacy: stderr names the log file and says only: %s", (shown, outcome) => {
	assert.equal(
		stderrFailure(outcome, `${shown}: ${SECRET_LINE}`, TODAY),
		`${shown} ${DETAILS}`,
	);
});

test.each([
	["no Claude login found", { result: null, problem: "no Claude login found" }],
	[
		"the run was stopped (SIGTERM)",
		{ result: null, problem: "aborted by user" },
	],
	["the session ended without a final result", { result: null, problem: null }],
	[
		NOT_LOGGED_IN,
		{ result: { ...ANSWERED, total_cost_usd: 0 }, problem: null },
	],
])(
	"A run that never reached the model has its failure printed as it is: %s",
	(failure, outcome) => {
		assert.equal(stderrFailure(outcome, failure, TODAY), failure);
	},
);

async function dryRun(token: string, env = {}, feedback?: string) {
	const folder = tempFolder("liminal-unit-scout-dry-run-");
	if (feedback !== undefined) {
		writeFileSync(join(folder, "feedback.json"), feedback);
	}
	const ran = await runScriptProcess(
		scriptPath("scout/scout.ts"),
		["--dry-run"],
		{
			CLAUDE_CODE_OAUTH_TOKEN: token,
			TMPDIR: folder,
			LIMINAL_CACHE: folder,
			SCOUT_SDK: join(folder, "no-sdk.js"),
			...env,
		},
	);
	return { ...ran, folder: folder };
}
afterAll(removeTempFolders);

test("security: a dry run whose output holds the subscription token twice is printed with [token removed] in place of every copy", async () => {
	const token = "sk-ant-oat01-unit-test-token-7d21";
	const ran = await dryRun(token, { LANG: token });

	assert.equal(ran.code, 0, ran.stderr);
	assert.ok(!(ran.stdout + ran.stderr).includes(token), "the token is printed");
	const { env } = JSON.parse(ran.stdout).options;
	assert.equal(env.LANG, "[token removed]");
	assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "[token removed]");
});

test("security: a run whose session ends on an error naming the subscription token prints and logs [token removed] in its place", async () => {
	const token = "sk-ant-oat01-unit-test-token-7d21";
	const repo = tempFolder("liminal-unit-scout-run-");
	for (const name of ["package.json", "scripts", "shared"]) {
		cpSync(name, join(repo, name), { recursive: true });
	}
	// Leaves the real SDK out
	mkdirSync(join(repo, "node_modules"));
	for (const name of ["entities", "fast-xml-parser", "undici"]) {
		symlinkSync(
			resolve("node_modules", name),
			join(repo, "node_modules", name),
		);
	}
	const result = {
		...ANSWERED,
		result: `Login ${token} failed`,
		total_cost_usd: 0,
	};
	const sdk = join(repo, "stand-in-sdk.mjs");
	writeFileSync(
		sdk,
		`export async function* query() { yield ${JSON.stringify(result)}; }\n`,
	);
	for (const tool of ["bwrap", "socat"]) {
		writeFileSync(join(repo, tool), "", { mode: 0o755 });
	}

	const ran = await runScriptProcess(
		join(repo, "scripts/scout/scout.ts"),
		["--foreground"],
		{
			CLAUDE_CODE_OAUTH_TOKEN: token,
			HOME: repo,
			LIMINAL_CACHE: repo,
			PATH: repo,
			SCOUT_SDK: sdk,
			TMPDIR: repo,
		},
	);

	const shown = "Login [token removed] failed";
	assert.equal(ran.stdout, `${shown}\n`);
	assert.equal(
		ran.stderr,
		`scout.ts: the run failed: the session ended on an error: ${shown}\n`,
	);
	const logs = join(repo, ".scout-logs");
	const [log = ""] = readdirSync(logs).map((name) =>
		readFileSync(join(logs, name), "utf8"),
	);
	assert.ok(log.includes(`${FINAL_HEADING}\n\n${shown}\n`), log);
	assert.ok(!log.includes(token), "the token is in the log");
});

test("security: a subscription token holding a line break is refused with 'CLAUDE_CODE_OAUTH_TOKEN must be one line' before a scratch folder is made", async () => {
	for (const token of [
		"sk-ant-oat01-first\nsecond",
		"sk-ant-oat01-first\rsecond",
	]) {
		const ran = await dryRun(token);

		assert.equal(ran.code, 1, JSON.stringify(token));
		assert.equal(
			ran.stderr,
			"scout.ts: CLAUDE_CODE_OAUTH_TOKEN must be one line\n",
		);
		assert.equal(ran.stdout, "");
		assert.deepEqual(
			readdirSync(ran.folder),
			[],
			"the run made a scratch folder",
		);
	}
});

test("security: on Linux, a sandbox tool that no PATH folder holds as an executable file is named missing", () => {
	const bin = join(REPOS, "sandbox-bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "socat"), "#!/bin/sh\n", { mode: 0o755 });
	writeFileSync(join(bin, "bwrap"), "#!/bin/sh\n", { mode: 0o644 });

	assert.deepEqual(
		missingSandboxTools("linux", `${join(REPOS, "no-such-folder")}:${bin}`),
		["bwrap"],
	);
});

test("the session's first message holds no disliked paper", async () => {
	const disliked = {
		id: "arxiv:2609.00001",
		title: "A note on sycophancy",
		abstract: "We note something about sycophancy.",
		date: "2026-10-03",
	};
	const ran = await dryRun(
		"sk-ant-oat01-unit-test-token-5b18",
		{},
		JSON.stringify({ liked: [], disliked: [disliked] }),
	);

	assert.equal(ran.code, 0, ran.stderr);
	const { prompt } = JSON.parse(ran.stdout);
	assert.ok(!prompt.includes(disliked.title), prompt);
	assert.ok(!prompt.includes(disliked.abstract), prompt);
});

test("scout.yml runs post-scout enrichment and push only after Pull the database succeeds", () => {
	const workflow = workflowText("scout.yml");
	const scout = jobOf(workflow, "scout");
	const publish = jobOf(workflow, "publish");

	assert.match(stepOf(scout, "Pull the database"), /\n {8}id: pull\n/);
	assert.match(scout, /\n {6}pulled: \$\{\{ steps\.pull\.outcome \}\}\n/);
	for (const name of [
		"Pack the scout's files for publish",
		"Hand the files to publish",
	]) {
		const step = stepOf(scout, name);
		assert.match(
			step,
			/\n {8}if: [^\n]*steps\.pull\.outcome == 'success'/,
			`${name} requires Pull the database to succeed:\n${step}`,
		);
	}
	assert.match(
		publish,
		/\n {4}if: [^\n]*needs\.scout\.outputs\.pulled == 'success'/,
	);
	assert.match(
		stepOf(publish, "Send the scout's log to the owner's page"),
		/\n {8}if: [^\n]*needs\.scout\.outputs\.scout != 'skipped'/,
	);
});
