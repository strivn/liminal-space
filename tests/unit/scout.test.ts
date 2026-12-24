import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	HookJSONOutput,
	Options,
	PreToolUseHookInput,
	SDKPermissionDenial,
	SDKResultError,
	SDKResultSuccess,
	Settings,
} from "@anthropic-ai/claude-agent-sdk";
import { afterAll, test } from "vitest";
import type * as Arxiv from "../../scripts/scout/arxiv/api.ts";
import type * as Scout from "../../scripts/scout/scout.ts";
import {
	bashAllowRules,
	commandLinesIn,
	filledIn,
	ruleMatches,
} from "../support/allow-list-readers.ts";
import {
	removeTempFolders,
	runScript,
	scriptPath,
	tempFolder,
} from "../support/run-script.ts";

const SCRIPT = new URL("../../scripts/scout/scout.ts", import.meta.url);

// Stops import starting a run
process.argv.push("--refused-by-the-scout-unit-tests");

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

const ENV_WITHOUT_LANG = {
	HOME: "/Users/ada",
	PATH: "/opt/homebrew/bin:/usr/bin:/bin",
	USER: "ada",
	TMPDIR: "/var/folders/xy/T/",
	SECRET_TOKEN: "unit-test-secret-token-6b0d",
};

function settingsOf(options: Options): Settings {
	const settings = options.settings;
	assert.ok(typeof settings === "object", "the options hold a settings object");
	return settings;
}

function permissionsOf(options: Options) {
	const permissions = settingsOf(options).permissions;
	assert.ok(permissions !== undefined, "the settings hold permissions");
	return permissions;
}

function envOf(options: Options) {
	const env = options.env;
	assert.ok(env !== undefined, "the options hold an environment");
	return env;
}

test("security: The scout runs with the project's settings only, and none of the owner's", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: ENV,
	});

	assert.equal(options.cwd, REPO);
	assert.deepEqual(options.settingSources, ["project"]);
	assert.deepEqual(settingsOf(options).claudeMdExcludes, ["**"]);
	assert.equal(settingsOf(options).disableClaudeAiConnectors, true);
	assert.equal(settingsOf(options).autoMemoryEnabled, false);
	assert.equal(settingsOf(options).disableAllHooks, true);
	assert.equal(settingsOf(options).disableBundledSkills, true);
	assert.equal(options.strictMcpConfig, true);
	assert.deepEqual(options.mcpServers, {});
	assert.deepEqual(options.plugins, []);
	assert.equal(options.permissionMode, "dontAsk");
});

test("security: The scout can't change folder", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: ENV,
	});

	const deny = permissionsOf(options).deny;
	assert.ok(Array.isArray(deny), "settings.permissions.deny is a list");
	assert.equal(
		deny.includes("Bash(cd *)"),
		true,
		`settings.permissions.deny was ${JSON.stringify(deny)}`,
	);
});

test("privacy: Only HOME, PATH, USER, TMPDIR and LANG pass from the environment to the scout, next to three variables the scout sets itself", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: ENV,
	});

	assert.deepEqual(options.env, {
		HOME: "/Users/ada",
		PATH: "/opt/homebrew/bin:/usr/bin:/bin",
		USER: "ada",
		TMPDIR: "/var/folders/xy/T/",
		LANG: "en_GB.UTF-8",
		CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
		BASH_MAX_TIMEOUT_MS: "1800000",
		CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
	});
	const json = JSON.stringify(options);
	assert.equal(
		json.includes("unit-test-api-key-1f7c"),
		false,
		"the value of ANTHROPIC_API_KEY is in the options",
	);
	const pluginDirsKept = json.includes("/Users/ada/.claude/mods/status-band");
	assert.equal(
		pluginDirsKept,
		false,
		"the value of CLAUDE_CODE_PLUGIN_DIRS is in the options",
	);
	assert.equal(
		json.includes("unit-test-secret-token-6b0d"),
		false,
		"the value of SECRET_TOKEN is in the options",
	);
});

test("LANG is en_US.UTF-8 when the environment has none", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: ENV_WITHOUT_LANG,
	});

	assert.deepEqual(options.env, {
		HOME: "/Users/ada",
		PATH: "/opt/homebrew/bin:/usr/bin:/bin",
		USER: "ada",
		TMPDIR: "/var/folders/xy/T/",
		LANG: "en_US.UTF-8",
		CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
		BASH_MAX_TIMEOUT_MS: "1800000",
		CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
	});
});

test("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS is 1 even when the environment sets it to 0", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const env = Object.assign({}, ENV, {
		CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0",
	});
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: env,
	});

	assert.equal(envOf(options).CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, "1");
});

test("security: The options allow the scratch folder and no other path outside the repo", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: ENV,
	});

	assert.deepEqual(options.additionalDirectories, [
		"/private/var/folders/xy/T/liminal-scout-AbC123",
	]);
	assert.deepEqual(settingsOf(options).permissions, {
		allow: [
			"Edit(//private/var/folders/xy/T/liminal-scout-AbC123/**)",
			"Read(//private/var/folders/xy/T/liminal-scout-AbC123/**)",
		],
		deny: DENY,
	});
});

test("Each run's options name its own scratch folder", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const first = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: "/var/folders/xy/T/liminal-scout-one111",
		env: ENV,
	});
	const second = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: "/var/folders/xy/T/liminal-scout-two222",
		env: ENV,
	});

	assert.deepEqual(first.additionalDirectories, [
		"/var/folders/xy/T/liminal-scout-one111",
	]);
	assert.deepEqual(permissionsOf(first).allow, [
		"Edit(//var/folders/xy/T/liminal-scout-one111/**)",
		"Read(//var/folders/xy/T/liminal-scout-one111/**)",
	]);
	assert.deepEqual(second.additionalDirectories, [
		"/var/folders/xy/T/liminal-scout-two222",
	]);
	assert.deepEqual(permissionsOf(second).allow, [
		"Edit(//var/folders/xy/T/liminal-scout-two222/**)",
		"Read(//var/folders/xy/T/liminal-scout-two222/**)",
	]);
	const namesTheOther = JSON.stringify(first).includes("liminal-scout-two222");
	assert.equal(
		namesTheOther,
		false,
		"the first run's options name the second's folder",
	);
});

test("security: Reading feedback.json is denied in the LIMINAL_CACHE folder, and a relative LIMINAL_CACHE is made absolute", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const run = { repo: REPO, home: HOME, scratch: SCRATCH, env: ENV };
	try {
		process.env.LIMINAL_CACHE = "/srv/cache with space";
		assert.ok(
			permissionsOf(scoutOptions(run)).deny?.includes(
				"Read(//srv/cache with space/feedback.json)",
			),
			"the deny names feedback.json in an absolute LIMINAL_CACHE",
		);
		process.env.LIMINAL_CACHE = "relative-cache";
		const relative = permissionsOf(scoutOptions(run)).deny || [];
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
	"LIMINAL_ALLOW_LOCAL=127.0.0.1:80 scripts/scout/web/fulltext.sh http://127.0.0.1/ /tmp/out",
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

for (const command of ASSIGNMENTS) {
	test(`security: A command that starts with a variable assignment is refused: ${command}`, async () => {
		const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);

		assert.equal(shellSyntaxProblem(command), "a variable assignment");
	});
}

const NOT_ASSIGNMENTS = [
	"TZ=Asia/Jakarta date +%F",
	"node scripts/scout/web/describe.ts site/digests.js --summary 'https://example.com/a' 'x=1 holds'",
	"node scripts/scout/arxiv/first-page.ts 2507.11473 x=1",
	"scripts/scout/web/fulltext.sh 'https://example.com/x?y=1' /tmp/liminal-scout-abc",
];

for (const command of NOT_ASSIGNMENTS) {
	test(`security: A command that does not start with a variable assignment passes the shell-syntax check: ${command}`, async () => {
		const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);

		assert.equal(shellSyntaxProblem(command), null);
	});
}

test("The scout's options hold exactly these settings, with the shell-syntax check on Bash calls, and no other key", async () => {
	const { scoutOptions, refuseShellSyntax }: typeof Scout = await import(
		SCRIPT.href
	);
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: ENV,
	});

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

test("The prompt gives the scout's role, the day and the scratch folder", async () => {
	const { scoutPrompt }: typeof Scout = await import(SCRIPT.href);
	const prompt = scoutPrompt({ today: "2026-10-06", scratch: SCRATCH });

	assert.equal(
		prompt,
		"You are the Liminal scout. Today is 2026-10-06. Your scratchpad directory is " +
			"/private/var/folders/xy/T/liminal-scout-AbC123: write temporary files, such as items.json, there.",
	);
});

test("The prompt names the day and folder it is given", async () => {
	const { scoutPrompt }: typeof Scout = await import(SCRIPT.href);
	const prompt = scoutPrompt({
		today: "2027-01-31",
		scratch: "/var/folders/zz/T/liminal-scout-Q9w8E7",
	});

	assert.equal(
		prompt,
		"You are the Liminal scout. Today is 2027-01-31. Your scratchpad directory is " +
			"/var/folders/zz/T/liminal-scout-Q9w8E7: write temporary files, such as items.json, there.",
	);
});

type RefusedRow = { command: string; what: string };

const REFUSED: RefusedRow[] = [
	{
		command: "node scripts/digests/digests.ts status site/digests.js > out.txt",
		what: "a redirect",
	},
	{
		command:
			"node scripts/digests/digests.ts status site/digests.js >> site/digests.js",
		what: "a redirect",
	},
	{
		command: "node scripts/digests/digests.ts status site/digests.js 2>&1",
		what: "a redirect",
	},
	{
		command:
			"node scripts/digests/digests.ts status site/digests.js < interests.md",
		what: "a redirect",
	},
	{
		command: "node scripts/digests/digests.ts status site/digests.js | tee x",
		what: "a pipe",
	},
	{
		command:
			"node scripts/digests/digests.ts status site/digests.js && echo hi",
		what: '"&&"',
	},
	{
		command: "node scripts/digests/digests.ts status site/digests.js ; echo hi",
		what: '";"',
	},
	{
		command: "node scripts/digests/digests.ts status site/digests.js &",
		what: '"&"',
	},
	{
		command: "node scripts/scout/arxiv/first-page.ts $(echo 2507.11473)",
		what: '"$("',
	},
	{
		command: "node scripts/scout/arxiv/first-page.ts `echo 2507.11473`",
		what: "a backquote",
	},
	{
		command: 'node scripts/scout/web/describe.ts site/digests.js "$HOME"',
		what: '"$" in quotes',
	},
	{
		command:
			"node scripts/scout/web/describe.ts site/digests.js 'https://example.com/a",
		what: "an unbalanced quote",
	},
	{
		command: "{ node scripts/digests/digests.ts status site/digests.js; }",
		what: '"{"',
	},
	{
		command: "(node scripts/digests/digests.ts status site/digests.js)",
		what: '"("',
	},
	{
		command: "node scripts/digests/digests.ts status site\\/digests.js",
		what: "a backslash",
	},
];

const INERT: string[] = [
	"node scripts/scout/web/describe.ts site/digests.js 'https://example.com/a?b=1&c=2'",
	"node scripts/scout/web/describe.ts site/digests.js --summary 'https://example.com/a' 'A sentence (with brackets); a $5 figure.'",
	"node scripts/scout/web/describe.ts site/digests.js --summary 'https://example.com/a' 'The brain'\\''s map of time.'",
	"scripts/scout/web/fulltext.sh 'https://example.com/x?y=1&z=2' /tmp/liminal-scout-abc",
	'node scripts/scout/web/describe.ts site/digests.js "https://example.com/a?b=1&c=2"',
	'node scripts/scout/arxiv/arxiv.ts --append site/digests.js --venue "FAccT 2026" --venue-source https://example.com/list 2507.11473',
	"TZ=Asia/Jakarta date +%F",
];

function namesWhat(problem: string, what: string): boolean {
	const quoted = what.match(/^"(.+)"( in quotes)?$/);
	if (quoted !== null && quoted[1] !== undefined) {
		return problem.includes(quoted[1]);
	}
	const words = what.split(" ").filter((word) => word !== "a" && word !== "an");
	const noun = words[0];
	assert.ok(noun !== undefined, `the "what" column has a word: ${what}`);
	return problem.toLowerCase().includes(noun.toLowerCase());
}

for (const row of REFUSED) {
	test(`security: A command with shell syntax outside quotes is refused, naming ${row.what}: ${row.command}`, async () => {
		const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);
		const problem = shellSyntaxProblem(row.command);

		assert.equal(
			typeof problem,
			"string",
			`the command is refused; the check returned ${JSON.stringify(problem)}`,
		);
		assert.ok(
			typeof problem === "string" && problem.length > 0,
			"the problem is not empty",
		);
		assert.ok(
			typeof problem === "string" && namesWhat(problem, row.what),
			`the problem names ${row.what}; it was ${JSON.stringify(problem)}`,
		);
	});
}

test("security: A command over two lines is refused, naming a newline", async () => {
	const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);
	const problem = shellSyntaxProblem(
		"node scripts/digests/digests.ts status site/digests.js\necho hi",
	);

	assert.equal(
		typeof problem,
		"string",
		`the command is refused; the check returned ${JSON.stringify(problem)}`,
	);
	assert.ok(
		typeof problem === "string" && namesWhat(problem, "a newline"),
		`the problem names a newline; it was ${JSON.stringify(problem)}`,
	);
});

test("security: A command with a lone carriage return is refused, naming a newline", async () => {
	const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);

	assert.equal(
		shellSyntaxProblem(
			"node scripts/digests/digests.ts status site/digests.js\recho hi",
		),
		"a newline",
	);
});

test("security: A command with a backslash inside double quotes is refused, naming the backslash", async () => {
	const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);

	assert.equal(
		shellSyntaxProblem(
			'node scripts/scout/web/describe.ts site/digests.js "https://example.com/a\\b"',
		),
		'a "\\" in quotes',
	);
});

for (const command of INERT) {
	test(`security: Text in quotes is not read as shell syntax: ${command}`, async () => {
		const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);

		assert.equal(shellSyntaxProblem(command), null);
	});
}

const SCOUT_MD = new URL("../../scripts/scout/scout.md", import.meta.url);

test("Every command scripts/scout/scout.md names passes the shell-syntax check", async () => {
	const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);
	const instructions = readFileSync(SCOUT_MD, "utf8");
	const commands = commandLinesIn(instructions.split("\n")).map((command) =>
		filledIn(command, "site/digests.js", SCRATCH),
	);
	assert.ok(
		commands.length > 12,
		`scripts/scout/scout.md names more than a dozen commands; found:\n${commands.join("\n")}`,
	);

	const refused = commands
		.map((command) => ({ command, problem: shellSyntaxProblem(command) }))
		.filter((checked) => checked.problem !== null);
	assert.deepEqual(refused, [], "commands the shell-syntax check refuses");
});

function preToolUse(toolName: string, toolInput: unknown): PreToolUseHookInput {
	return {
		hook_event_name: "PreToolUse",
		tool_name: toolName,
		tool_input: toolInput,
		tool_use_id: "toolu_01UnitTestShellSyntax0001",
		session_id: "8f14e45f-ceea-467f-a8e9-2a1c3b5d7e90",
		transcript_path:
			"/Users/ada/.claude/projects/-Users-ada-liminal-space/8f14e45f-ceea-467f-a8e9-2a1c3b5d7e90.jsonl",
		cwd: REPO,
	};
}

async function hookAnswer(input: PreToolUseHookInput): Promise<HookJSONOutput> {
	const { refuseShellSyntax }: typeof Scout = await import(SCRIPT.href);
	return refuseShellSyntax(input, input.tool_use_id, {
		signal: new AbortController().signal,
	});
}

function preToolUseOutput(answer: HookJSONOutput) {
	assert.ok(
		"hookSpecificOutput" in answer && answer.hookSpecificOutput !== undefined,
		`the answer has hookSpecificOutput; it was ${JSON.stringify(answer)}`,
	);
	const output = answer.hookSpecificOutput;
	assert.equal(output.hookEventName, "PreToolUse");
	assert.ok(
		output.hookEventName === "PreToolUse",
		"the hook-specific output is PreToolUse's",
	);
	return output;
}

test("security: A Bash call the check refuses is denied with the reason", async () => {
	const answer = await hookAnswer(
		preToolUse("Bash", {
			command:
				"node scripts/digests/digests.ts status site/digests.js > out.txt",
		}),
	);

	const output = preToolUseOutput(answer);
	assert.equal(output.permissionDecision, "deny");
	const reason = output.permissionDecisionReason;
	assert.equal(typeof reason, "string", "the deny has a reason");
	assert.ok(
		typeof reason === "string" && /redirect/i.test(reason),
		`the reason names a redirect; it was ${JSON.stringify(reason)}`,
	);
});

test("The shell-syntax check leaves a Bash call without shell syntax to the allow list", async () => {
	const answer = await hookAnswer(
		preToolUse("Bash", {
			command: "node scripts/digests/digests.ts status site/digests.js",
		}),
	);

	assert.deepEqual(answer, {});
});

test("The shell-syntax check leaves a Read call to the allow list", async () => {
	const answer = await hookAnswer(
		preToolUse("Read", { file_path: "/Users/ada/liminal-space/interests.md" }),
	);

	assert.deepEqual(answer, {});
});

test("The shell-syntax check leaves a WebFetch call to the allow list", async () => {
	const answer = await hookAnswer(
		preToolUse("WebFetch", {
			url: "https://example.com/",
			prompt: "What does the page say?",
		}),
	);

	assert.deepEqual(answer, {});
});

test("security: A Bash call without command text is denied", async () => {
	const answer = await hookAnswer(preToolUse("Bash", { description: "hm" }));

	const output = preToolUseOutput(answer);
	assert.equal(output.permissionDecision, "deny");
});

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

function finalResult(
	permissionDenials: SDKPermissionDenial[],
): SDKResultSuccess {
	return {
		type: "result",
		subtype: "success",
		is_error: false,
		result: FINAL_MESSAGE,
		total_cost_usd: 1.25,
		num_turns: 42,
		session_id: SESSION_ID,
		permission_denials: permissionDenials,
	} as SDKResultSuccess;
}

function linesAfterRefusedHeading(section: string) {
	const lines = section.split("\n");
	const headingAt = lines.indexOf(REFUSED_HEADING);
	assert.notEqual(
		headingAt,
		-1,
		`the section has the line "${REFUSED_HEADING}"; it was:\n${section}`,
	);
	const headingOnce = lines.lastIndexOf(REFUSED_HEADING) === headingAt;
	assert.equal(
		headingOnce,
		true,
		`the heading appears once; the section was:\n${section}`,
	);

	const after = lines.slice(headingAt + 1);
	let last = after[after.length - 1];
	while (last !== undefined && last.trim() === "") {
		after.pop();
		last = after[after.length - 1];
	}
	return after;
}

function assertRefusedNone(section: string) {
	const after = linesAfterRefusedHeading(section);
	const nonBlank = after.filter((line) => line.trim() !== "");
	assert.deepEqual(nonBlank, ["(none)"], `the section was:\n${section}`);
}

test('The run\'s log lists the refused tool calls under "Refused by the allow list", one line each, in order', async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const result = finalResult([
		{
			tool_name: "Write",
			tool_use_id: "toolu_01",
			tool_input: { file_path: "/Users/ada/.zshrc", content: "alias x=y\n" },
		},
		{
			tool_name: "Bash",
			tool_use_id: "toolu_02",
			tool_input: {
				command: "curl -s https://example.org/feed.xml",
				description: "Fetch the feed",
			},
		},
		{
			tool_name: "WebSearch",
			tool_use_id: "toolu_03",
			tool_input: {
				query: "agent memory benchmark",
				allowed_domains: ["example.org"],
			},
		},
		{
			tool_name: "WebFetch",
			tool_use_id: "toolu_04",
			tool_input: {
				url: "https://example.org/news/2",
				prompt: "Give the title and date",
			},
		},
	]);
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	assert.deepEqual(linesAfterRefusedHeading(section), [
		"",
		"- Write: /Users/ada/.zshrc",
		"- Bash: curl -s https://example.org/feed.xml",
		'- WebSearch: {"query":"agent memory benchmark","allowed_domains":["example.org"]}',
		"- WebFetch: https://example.org/news/2",
	]);
});

test("The run's log puts the refused tool calls after the final message", async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const result = finalResult([
		{
			tool_name: "Bash",
			tool_use_id: "toolu_01",
			tool_input: { command: "rm -rf .fulltext", description: "Clean" },
		},
	]);
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	const finalHeadingAt = section.indexOf(FINAL_HEADING);
	const firstLineAt = section.indexOf(FINAL_FIRST_LINE);
	const lastLineAt = section.indexOf(FINAL_LAST_LINE);
	const refusedHeadingAt = section.indexOf(REFUSED_HEADING);
	assert.notEqual(
		finalHeadingAt,
		-1,
		`the section has "${FINAL_HEADING}"; it was:\n${section}`,
	);
	assert.notEqual(
		firstLineAt,
		-1,
		`the section holds the final message's first line; it was:\n${section}`,
	);
	assert.notEqual(
		lastLineAt,
		-1,
		`the section holds the final message's last line; it was:\n${section}`,
	);
	assert.equal(
		finalHeadingAt < firstLineAt,
		true,
		`the final message comes after its heading:\n${section}`,
	);
	assert.equal(
		firstLineAt < lastLineAt,
		true,
		`the final message's lines keep their order:\n${section}`,
	);
	assert.equal(
		lastLineAt < refusedHeadingAt,
		true,
		`the refused part comes after the final message:\n${section}`,
	);
	assert.deepEqual(linesAfterRefusedHeading(section), [
		"",
		"- Bash: rm -rf .fulltext",
	]);
});

test("The run's log holds the final message and the cost, and no line to reopen the session", async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const result = finalResult([]);
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	const reopen = section
		.split("\n")
		.filter((text) => text.startsWith("Reopen"));
	assert.deepEqual(
		reopen,
		[],
		`the section has no Reopen line; it was:\n${section}`,
	);
	const firstLineHeld = section.includes(FINAL_FIRST_LINE);
	assert.equal(
		firstLineHeld,
		true,
		`the section holds the final message's first line; it was:\n${section}`,
	);
	const lastLineHeld = section.includes(FINAL_LAST_LINE);
	assert.equal(
		lastLineHeld,
		true,
		`the section holds the final message's last line; it was:\n${section}`,
	);
	assert.equal(
		section.includes("1.25"),
		true,
		`the section holds the cost, 1.25; it was:\n${section}`,
	);
});

test("The run's log shows a refused call by its command, else its file path, else its URL", async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const result = finalResult([
		{
			tool_name: "Probe",
			tool_use_id: "toolu_01",
			tool_input: { command: "ls -la", file_path: "/etc/hosts" },
		},
		{
			tool_name: "Probe",
			tool_use_id: "toolu_02",
			tool_input: { command: ["ls", "-la"], file_path: "/etc/hosts" },
		},
		{
			tool_name: "Probe",
			tool_use_id: "toolu_03",
			tool_input: { file_path: "/etc/hosts", url: "https://a.test/" },
		},
		{
			tool_name: "Probe",
			tool_use_id: "toolu_04",
			tool_input: { file_path: 7, url: "https://example.org/b" },
		},
	]);
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	assert.deepEqual(linesAfterRefusedHeading(section), [
		"",
		"- Probe: ls -la",
		"- Probe: /etc/hosts",
		"- Probe: /etc/hosts",
		"- Probe: https://example.org/b",
	]);
});

test("The run's log turns each stretch of spaces, tabs and line breaks in a refused call into one space", async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const result = finalResult([
		{
			tool_name: "Bash",
			tool_use_id: "toolu_01",
			tool_input: {
				command:
					'for id in 2510.01234 2510.05678; do\n  node scripts/scout/arxiv/arxiv.ts "$id"\ndone',
			},
		},
		{
			tool_name: "Bash",
			tool_use_id: "toolu_02",
			tool_input: { command: 'grep  -c\t"date"   site/digests.js' },
		},
	]);
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	assert.deepEqual(linesAfterRefusedHeading(section), [
		"",
		'- Bash: for id in 2510.01234 2510.05678; do node scripts/scout/arxiv/arxiv.ts "$id" done',
		'- Bash: grep -c "date" site/digests.js',
	]);
});

test('The run\'s log cuts a refused call longer than 200 characters to 200 and adds "…"', async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const longCommand =
		"echo word-0001 word-0002 word-0003 word-0004 word-0005 word-0006 word-0007 word-0008 word-0009 word-0010 " +
		"word-0011 word-0012 word-0013 word-0014 word-0015 word-0016 word-0017 word-0018 word-0019 word-0020 " +
		"word-0021 word-0022 word-0023 word-0024 word-0025";
	const command200 =
		"echo word-0001 word-0002 word-0003 word-0004 word-0005 word-0006 word-0007 word-0008 word-0009 word-0010 " +
		"word-0011 word-0012 word-0013 word-0014 word-0015 word-0016 word-0017 word-0018 word-0019 12345";
	const result = finalResult([
		{
			tool_name: "Bash",
			tool_use_id: "toolu_01",
			tool_input: { command: longCommand },
		},
		{
			tool_name: "Bash",
			tool_use_id: "toolu_02",
			tool_input: { command: command200 },
		},
	]);
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	assert.deepEqual(linesAfterRefusedHeading(section), [
		"",
		"- Bash: echo word-0001 word-0002 word-0003 word-0004 word-0005 word-0006 word-0007 word-0008 word-0009 " +
			"word-0010 word-0011 word-0012 word-0013 word-0014 word-0015 word-0016 word-0017 word-0018 word-0019 word-…",
		"- Bash: echo word-0001 word-0002 word-0003 word-0004 word-0005 word-0006 word-0007 word-0008 word-0009 " +
			"word-0010 word-0011 word-0012 word-0013 word-0014 word-0015 word-0016 word-0017 word-0018 word-0019 12345",
	]);
});

test("The run's log collapses the spaces in a refused call before cutting it to 200 characters", async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const spacedCommand =
		"node scripts/scout/arxiv/arxiv.ts" +
		" ".repeat(150) +
		"--append site/digests.js 2510.01234";
	const result = finalResult([
		{
			tool_name: "Bash",
			tool_use_id: "toolu_01",
			tool_input: { command: spacedCommand },
		},
	]);
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	assert.deepEqual(linesAfterRefusedHeading(section), [
		"",
		"- Bash: node scripts/scout/arxiv/arxiv.ts --append site/digests.js 2510.01234",
	]);
});

test('The run\'s log reads "(none)" under "Refused by the allow list" when permission_denials is empty', async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const result = finalResult([]);
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	assertRefusedNone(section);
});

test('The run\'s log reads "(none)" under "Refused by the allow list" when the result has no permission_denials field', async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const result = finalResult([]);
	// tsc refuses delete
	Reflect.deleteProperty(result, "permission_denials");
	const section = logSection(
		STARTED,
		ENDED,
		{ result: result, problem: null },
		null,
	);

	assertRefusedNone(section);
});

test('The log of a run with no result says what failed, and reads "(none)" under "Refused by the allow list"', async () => {
	const { logSection }: typeof Scout = await import(SCRIPT.href);
	const failure = "Error: getaddrinfo ENOTFOUND api.anthropic.com";
	const section = logSection(
		STARTED,
		ENDED,
		{ result: null, problem: null },
		failure,
	);

	assert.equal(
		section.includes(failure),
		true,
		`the section says what failed; it was:\n${section}`,
	);
	assertRefusedNone(section);
});

test("An arXiv request that was refused is listed in the next run's log only, and then cleared", async () => {
	const { logRun, logSection }: typeof Scout = await import(SCRIPT.href);
	const { recordRefusal }: typeof Arxiv = await import(
		new URL("../../scripts/scout/arxiv/api.ts", import.meta.url).href
	);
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

function errorResult(text: string): SDKResultSuccess {
	return {
		type: "result",
		subtype: "success",
		is_error: true,
		result: text,
		total_cost_usd: 0.01,
		num_turns: 1,
		session_id: SESSION_ID,
		permission_denials: [] as SDKPermissionDenial[],
	} as SDKResultSuccess;
}

function stoppedResult(
	subtype: SDKResultError["subtype"],
	errors: string[],
): SDKResultError {
	return {
		type: "result",
		subtype: subtype,
		is_error: true,
		errors: errors,
		total_cost_usd: 0.01,
		num_turns: 1,
		session_id: SESSION_ID,
		permission_denials: [] as SDKPermissionDenial[],
	} as SDKResultError;
}

test("privacy: A session that ended on an error is reported on stderr without the error's text", async () => {
	const { stderrFailure }: typeof Scout = await import(SCRIPT.href);
	const text = `API Error: 400 ${SECRET_LINE}`;
	const outcome = { result: errorResult(text), problem: null };
	const failure = `the session ended on an error: ${text}`;

	const shown = stderrFailure(outcome, failure, TODAY);

	assert.equal(
		shown,
		"the session ended on an error (details in .scout-logs/2026-11-05.md)",
	);
	assert.equal(shown.includes("SECRET-LINE"), false, `stderr's text: ${shown}`);
});

test("privacy: A session the SDK stopped early is reported on stderr by its subtype, without the SDK's error texts", async () => {
	const { stderrFailure }: typeof Scout = await import(SCRIPT.href);
	const outcome = {
		result: stoppedResult("error_max_turns", [SECRET_LINE]),
		problem: null,
	};
	const failure = `the session stopped early (error_max_turns): ${SECRET_LINE}`;

	const shown = stderrFailure(outcome, failure, TODAY);

	assert.equal(
		shown,
		"the session stopped early (error_max_turns) (details in .scout-logs/2026-11-05.md)",
	);
	assert.equal(shown.includes("SECRET-LINE"), false, `stderr's text: ${shown}`);
});

test("privacy: A session that stopped early and then threw is reported on stderr without either error text", async () => {
	const { stderrFailure }: typeof Scout = await import(SCRIPT.href);
	const outcome = {
		result: stoppedResult("error_during_execution", [SECRET_LINE]),
		problem: `Claude Code process exited with code 1: ${SECRET_LINE}`,
	};
	const failure = `the session stopped early (error_during_execution): ${SECRET_LINE}; ${outcome.problem}`;

	const shown = stderrFailure(outcome, failure, TODAY);

	assert.equal(shown.includes("SECRET-LINE"), false, `stderr's text: ${shown}`);
	assert.equal(
		shown.includes("the session stopped early (error_during_execution)"),
		true,
		`stderr's text: ${shown}`,
	);
	assert.equal(
		shown.includes(".scout-logs/2026-11-05.md"),
		true,
		`stderr's text: ${shown}`,
	);
});

test("A run the SDK couldn't start has its failure printed as it is", async () => {
	const { stderrFailure }: typeof Scout = await import(SCRIPT.href);
	const failure = "no Claude login found";
	const outcome = { result: null, problem: failure };

	assert.equal(stderrFailure(outcome, failure, TODAY), failure);
});

test("A stopped run has its failure printed as it is", async () => {
	const { stderrFailure }: typeof Scout = await import(SCRIPT.href);
	const failure = "the run was stopped (SIGTERM)";
	const outcome = {
		result: null,
		problem: "Claude Code process aborted by user",
	};

	assert.equal(stderrFailure(outcome, failure, TODAY), failure);
});

test("A session that ended without a final result has its failure printed as it is", async () => {
	const { stderrFailure }: typeof Scout = await import(SCRIPT.href);
	const failure = "the session ended without a final result";

	assert.equal(
		stderrFailure({ result: null, problem: null }, failure, TODAY),
		failure,
	);
});

test("A session that never reached the model has its error printed as it is", async () => {
	const { stderrFailure }: typeof Scout = await import(SCRIPT.href);
	const text = "Not logged in · Please run /login";
	const result = { ...errorResult(text), total_cost_usd: 0 };
	const failure = `the session ended on an error: ${text}`;

	assert.equal(
		stderrFailure({ result: result, problem: null }, failure, TODAY),
		failure,
	);
});

test("The options append scripts/scout/scout.md to Claude Code's own system prompt", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: ENV,
	});

	assert.deepEqual(options.systemPrompt, {
		type: "preset",
		preset: "claude_code",
		append: readFileSync(join(REPO, "scripts", "scout", "scout.md"), "utf8"),
	});
});

test("The options leave out every instruction file: CLAUDE.md, AGENTS.md and any other", async () => {
	const { scoutOptions }: typeof Scout = await import(SCRIPT.href);
	const options = scoutOptions({
		repo: REPO,
		home: HOME,
		scratch: SCRATCH,
		env: ENV,
	});

	assert.deepEqual(settingsOf(options).claudeMdExcludes, ["**"]);
});

test("Every command scripts/scout/scout.md names is on the allow list", () => {
	const instructions = readFileSync(SCOUT_MD, "utf8");
	const commands = commandLinesIn(instructions.split("\n")).map((command) =>
		filledIn(command, "site/digests.js", SCRATCH),
	);
	assert.ok(
		commands.length > 12,
		`scripts/scout/scout.md names more than a dozen commands; found:\n${commands.join("\n")}`,
	);

	const rules = bashAllowRules();
	const unmatched = commands.filter(
		(command) => !rules.some((rule) => ruleMatches(rule, command)),
	);
	assert.deepEqual(unmatched, [], "commands no Bash rule allows");
});

for (const command of [
	"TZ=Asia/Jakarta date -f /proc/self/environ",
	"TZ=Asia/Jakarta date +%F -f /proc/self/environ",
]) {
	test(`security: The date command with anything but "+%F" is refused by the allow list: ${command}`, () => {
		const allowedBy = bashAllowRules().filter((rule) =>
			ruleMatches(rule, command),
		);

		assert.deepEqual(allowedBy, []);
	});
}

test("The date command reading today's date in Jakarta is allowed", () => {
	const command = "TZ=Asia/Jakarta date +%F";

	assert.ok(
		bashAllowRules().some((rule) => ruleMatches(rule, command)),
		`a Bash rule allows ${command}`,
	);
});

async function dryRun(token: string) {
	const folder = tempFolder("liminal-unit-scout-dry-run-");
	const ran = await runScript(scriptPath("scout/scout.ts"), ["--dry-run"], {
		CLAUDE_CODE_OAUTH_TOKEN: token,
		TMPDIR: folder,
		LIMINAL_CACHE: folder,
		SCOUT_SDK: join(folder, "no-sdk.js"),
	});
	return { ...ran, folder: folder };
}
afterAll(removeTempFolders);

test("security: a dry run with the subscription token set is printed with [token removed] in its place", async () => {
	const token = "sk-ant-oat01-unit-test-token-3c9e";
	const ran = await dryRun(token);

	assert.equal(ran.code, 0, ran.stderr);
	assert.ok(!ran.stdout.includes(token), "the token is in the output");
	assert.ok(!ran.stderr.includes(token), "the token is on stderr");
	const printed = JSON.parse(ran.stdout);
	assert.equal(printed.options.env.CLAUDE_CODE_OAUTH_TOKEN, "[token removed]");
});

test("security: a dry run whose output holds the subscription token twice is printed with every copy removed", async () => {
	const token = "sk-ant-oat01-unit-test-token-7d21";
	const folder = tempFolder("liminal-unit-scout-dry-run-");
	// LANG is printed twice
	const ran = await runScript(scriptPath("scout/scout.ts"), ["--dry-run"], {
		CLAUDE_CODE_OAUTH_TOKEN: token,
		LANG: token,
		TMPDIR: folder,
		LIMINAL_CACHE: folder,
		SCOUT_SDK: join(folder, "no-sdk.js"),
	});

	assert.equal(ran.code, 0, ran.stderr);
	assert.ok(
		!ran.stdout.includes(token),
		"a copy of the token is in the output",
	);
	const printed = JSON.parse(ran.stdout);
	assert.equal(printed.options.env.LANG, "[token removed]");
	assert.equal(printed.options.env.CLAUDE_CODE_OAUTH_TOKEN, "[token removed]");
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

test("security: on Linux, a sandbox tool that no PATH folder holds as an executable file is named missing", async () => {
	const { missingSandboxTools }: typeof Scout = await import(SCRIPT.href);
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
	const folder = tempFolder("liminal-unit-scout-dislikes-");
	const disliked = {
		id: "arxiv:2609.00001",
		title: "A note on sycophancy",
		abstract: "We note something about sycophancy.",
		date: "2026-10-03",
	};
	writeFileSync(
		join(folder, "feedback.json"),
		JSON.stringify({ liked: [], disliked: [disliked] }),
	);
	const ran = await runScript(scriptPath("scout/scout.ts"), ["--dry-run"], {
		CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-unit-test-token-5b18",
		TMPDIR: folder,
		LIMINAL_CACHE: folder,
		SCOUT_SDK: join(folder, "no-sdk.js"),
	});

	assert.equal(ran.code, 0, ran.stderr);
	const { prompt } = JSON.parse(ran.stdout);
	assert.ok(!prompt.includes(disliked.title), prompt);
	assert.ok(!prompt.includes(disliked.abstract), prompt);
});

test("scout.yml runs post-scout enrichment and push only after Pull the database succeeds", () => {
	const workflow = readFileSync(
		new URL("../../.github/workflows/scout.yml", import.meta.url),
		"utf8",
	);
	const jobOf = (name: string, next: string) => {
		const from = workflow.indexOf(`\n  ${name}:\n`);
		const to = workflow.indexOf(`\n  ${next}:\n`);
		assert.ok(from > -1 && to > from, `missing job: ${name}`);
		return workflow.slice(from, to);
	};
	const stepOf = (job: string, name: string) => {
		const header = `      - name: ${name}\n`;
		const from = job.indexOf(header);
		assert.notEqual(from, -1, `missing step: ${name}`);
		const next = job.indexOf("\n      - ", from + header.length);
		return job.slice(from, next === -1 ? job.length : next);
	};
	const scout = jobOf("scout", "publish");
	const publish = jobOf("publish", "backfill");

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

test("a scout command carrying --ad-hoc is refused", async () => {
	const { shellSyntaxProblem }: typeof Scout = await import(SCRIPT.href);

	for (const command of [
		"node scripts/digests/digests.ts add site/digests.js items.json --ad-hoc",
		"node scripts/scout/arxiv/arxiv.ts --append site/digests.js --ad-hoc -- 2507.11473",
		"node scripts/scout/proceedings/proceedings.ts --append site/digests.js --crossref '--ad-hoc' -- 10.1/x",
		'node scripts/scout/web/paper.ts --append site/digests.js "--ad-hoc" claim.json',
		"node scripts/digests/digests.ts add site/digests.js items.json --ad''-hoc",
		'node scripts/digests/digests.ts add site/digests.js items.json --ad""-hoc',
		"node scripts/digests/digests.ts add site/digests.js items.json -'-ad-hoc'",
		"node scripts/digests/digests.ts add site/digests.js items.json --ad-ho'c'",
	]) {
		assert.equal(shellSyntaxProblem(command), '"--ad-hoc"', command);
	}
	assert.equal(
		shellSyntaxProblem(
			"node scripts/scout/arxiv/arxiv.ts --append site/digests.js -- 2507.11473",
		),
		null,
	);
});
