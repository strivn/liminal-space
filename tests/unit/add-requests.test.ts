import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, test, vi } from "vitest";
import {
	runAddScript,
	runScript,
	scriptTimeoutMs,
} from "../../scripts/deploy/add-requests.ts";

test("The limit is 5 minutes when ADD_SCRIPT_TIMEOUT_MS is unset or empty", () => {
	assert.equal(scriptTimeoutMs(undefined), 300000);
	assert.equal(scriptTimeoutMs(""), 300000);
});

test("A positive whole number of milliseconds is the limit", () => {
	assert.equal(scriptTimeoutMs("500"), 500);
	assert.equal(scriptTimeoutMs("1"), 1);
});

test("A limit larger than a timer can hold is refused, naming ADD_SCRIPT_TIMEOUT_MS", () => {
	assert.throws(() => scriptTimeoutMs("2147483648"), /ADD_SCRIPT_TIMEOUT_MS/);
});

test.each(["0", "1.5"])(
	"A limit of %s is refused, naming ADD_SCRIPT_TIMEOUT_MS",
	(value) => {
		assert.throws(() => scriptTimeoutMs(value), /ADD_SCRIPT_TIMEOUT_MS/);
	},
);

const STORY = {
	type: "news",
	title: "Fixture story",
	authors: [],
	published: "2026-10-04",
	source: "Example",
	url: "https://example.com/story",
};
const CLAIM = {
	title: "Fixture paper",
	authors: ["Yann LeCun"],
	venue: "Fixture Journal",
	url: "https://example.com/paper",
};

const FOLDER = mkdtempSync(join(tmpdir(), "liminal-unit-add-requests-"));
afterAll(() => {
	rmSync(FOLDER, { recursive: true, force: true });
});

function scriptWith(name: string, code: string) {
	const file = join(FOLDER, name);
	writeFileSync(file, code);
	return pathToFileURL(file).href;
}

test("limit: A script that runs past its limit is stopped within seconds, and the run says it took too long", () => {
	const marker = join(FOLDER, "sleeper.pid");
	const script = scriptWith(
		"sleeper.mjs",
		`import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, String(process.pid));
await new Promise((resolve) => setTimeout(resolve, 30000));`,
	);
	const written = vi.spyOn(console, "error").mockImplementation(() => {});
	const started = Date.now();
	const ran = runScript(script, [], 5000);
	const said = written.mock.calls.map((call) => String(call[0]));
	written.mockRestore();
	expect(ran.timedOut).toBe(true);
	expect(Date.now() - started).toBeLessThan(10_000);
	expect(said.join("\n")).toContain("took longer than 5000 ms and was stopped");
	expect(() => process.kill(Number(readFileSync(marker, "utf8")), 0)).toThrow(
		/ESRCH/,
	);
});

test("privacy: A script is run without the sync token or Cloudflare's token in its environment", () => {
	const names = [
		"ACCESS_SYNC_ID",
		"ACCESS_SYNC_SECRET",
		"CLOUDFLARE_API_TOKEN",
	];
	for (const name of names) {
		vi.stubEnv(name, "secret-value");
	}
	vi.stubEnv("LIMINAL_PLAIN", "kept");
	const script = scriptWith(
		"env.mjs",
		`console.log(JSON.stringify([${JSON.stringify(names)}.map((name) => process.env[name] ?? null), process.env.LIMINAL_PLAIN]));`,
	);
	const ran = runScript(script, [], 20_000);
	vi.unstubAllEnvs();
	expect(JSON.parse(ran.stdout)).toEqual([[null, null, null], "kept"]);
});

test("a links request naming the same URL twice marks the first added and the second already there", () => {
	const digests = join(FOLDER, "duplicate-links.js");
	writeFileSync(digests, "");
	const links = [STORY, STORY];
	const itemsFile = join(FOLDER, "duplicate-links.json");
	writeFileSync(itemsFile, JSON.stringify(links));
	const ran = runAddScript(
		"../digests/digests.ts",
		["add", digests, itemsFile, "--ad-hoc"],
		["entry 1", "entry 2"],
		{ folder: FOLDER, timeoutMs: 20_000 },
	);
	expect([ran.outcomes.get("entry 1"), ran.outcomes.get("entry 2")]).toEqual([
		{ outcome: "added" },
		{ outcome: "already there" },
	]);
});

test("an outcome for an id that wasn't asked for is dropped, and an asked id without one says how the script ended", () => {
	const script = scriptWith(
		"outcomes.mjs",
		`import { writeFileSync } from "node:fs";
writeFileSync(process.env.ADD_OUTCOMES_FILE, ["a", "other"].map((id) => JSON.stringify({ id: id, outcome: "added" })).join("\\n"));
process.exit(3);`,
	);
	const ran = runAddScript(script, [], ["a", "b"], {
		folder: FOLDER,
		timeoutMs: 20_000,
	});
	expect([...ran.outcomes]).toEqual([["a", { outcome: "added" }]]);
	expect(ran.unanswered).toBe(
		"outcomes.mjs ended with exit code 3 without naming it",
	);
});

test.each([
	{
		what: "a link the checks refuse",
		script: "../digests/digests.ts",
		args: (digests: string, input: string) => ["add", digests, input],
		input: [{ ...STORY, title: "" }],
		asked: "entry 1",
		expected: { outcome: "failed", reason: "refused: title is missing" },
	},
	{
		what: "a paper the checks refuse",
		script: "../scout/web/paper.ts",
		args: (digests: string, input: string) => ["--append", digests, input],
		input: { ...CLAIM, url: "https://arxiv.org/abs/2601.00001" },
		asked: "url:https://arxiv.org/abs/2601.00001",
		expected: {
			outcome: "failed",
			reason: expect.stringMatching(/^(?!refused).*arXiv id 2601\.00001/),
		},
	},
	{
		what: "a paper stored before",
		script: "../scout/web/paper.ts",
		args: (digests: string, input: string) => ["--append", digests, input],
		input: CLAIM,
		asked: `url:${CLAIM.url}`,
		expected: { outcome: "already there" },
	},
	{
		what: "an arXiv paper neither address gives",
		script: "../scout/arxiv/arxiv.ts",
		args: (digests: string) => ["--append", digests, "2601.00001"],
		input: null,
		asked: "2601.00001",
		expected: {
			outcome: "failed",
			reason: expect.stringMatching(/^not fetched: OAI-PMH ./),
		},
	},
])("$what gets its own outcome", ({ script, args, input, asked, expected }) => {
	vi.stubEnv("ARXIV_API", "http://127.0.0.1:1/api");
	vi.stubEnv("ARXIV_OAI", "http://127.0.0.1:1/oai");
	vi.stubEnv("ARXIV_PAUSE_MS", "1");
	const digests = join(FOLDER, "stored.js");
	writeFileSync(
		digests,
		`digest({"date":"2026-10-01","entries":[{"id":"url:${CLAIM.url}"}]});\n`,
	);
	const inputFile = join(FOLDER, "input.json");
	writeFileSync(inputFile, JSON.stringify(input));
	const ran = runAddScript(script, args(digests, inputFile), [asked], {
		folder: FOLDER,
		timeoutMs: 20_000,
	});
	vi.unstubAllEnvs();
	expect(ran.outcomes.get(asked)).toEqual(expected);
});

test("a script that stops before it reaches any id gives its own message as the reason", () => {
	const digests = join(FOLDER, "broken.js");
	writeFileSync(digests, "digest({oops);\n");
	const ran = runAddScript(
		"../digests/digests.ts",
		["add", digests, "none.json"],
		["entry 1"],
		{ folder: FOLDER, timeoutMs: 20_000 },
	);
	expect(ran.outcomes.size).toBe(0);
	expect(ran.unanswered).toMatch(/^line 1 of .+broken\.js doesn't load/);
});
