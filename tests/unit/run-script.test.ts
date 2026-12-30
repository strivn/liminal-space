import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import {
	removeTempFolders,
	runScript,
	runScriptProcess,
	tempFolder,
} from "../support/run-script.ts";

afterAll(removeTempFolders);
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

function fixture(code: string): string {
	const file = join(tempFolder("liminal-unit-run-script-"), "fixture.ts");
	writeFileSync(file, code);
	return file;
}

describe("a script run in a thread and in its own process", () => {
	test.each([
		[
			"succeeds with much output",
			`for (let k = 0; k < 2000; k += 1) console.log(k + " " + "x".repeat(500));
console.error(process.argv.slice(2).join("|"), process.env.LIMINAL_ADDED);`,
			0,
		],
		[
			"calls process.exit(1)",
			`console.log("one");
console.log("two");
console.error("why");
process.exit(1);`,
			1,
		],
		[
			"sets process.exitCode",
			`process.exitCode = 1;
console.log("one");
console.error("why");`,
			1,
		],
	])("gives the same result when it %s", async (_what, code, status) => {
		const script = fixture(code);
		const env = { LIMINAL_ADDED: "added" };
		const thread = await runScript(script, ["a b", "--c"], env);
		const real = await runScriptProcess(script, ["a b", "--c"], env);
		expect(thread.code).toBe(status);
		expect(thread).toEqual(real);
	});

	test("gives code 1 and the error's message when it crashes", async () => {
		const script = fixture(
			`console.log("before");\nthrow new Error("the fixture broke");`,
		);
		for (const run of [runScript, runScriptProcess]) {
			const ran = await run(script, []);
			expect(ran.code).toBe(1);
			expect(ran.stdout).toBe("before\n");
			expect(ran.stderr).toContain("the fixture broke");
		}
	});

	test("leaves a variable given as undefined unset", async () => {
		vi.stubEnv("LIMINAL_GONE", "set");
		const script = fixture(`console.log("LIMINAL_GONE" in process.env);`);
		for (const run of [runScript, runScriptProcess]) {
			const ran = await run(script, [], { LIMINAL_GONE: undefined });
			expect(ran.stdout).toBe("false\n");
		}
	});
});

test("a script given a folder reads a relative file name there", async () => {
	const folder = tempFolder("liminal-unit-run-script-cwd-");
	writeFileSync(join(folder, "notes.txt"), "from the folder");
	const script = fixture(
		`import { readFileSync } from "node:fs";
process.stdout.write(readFileSync("notes.txt", "utf8"));`,
	);
	const ran = await runScriptProcess(script, [], {}, folder);
	expect(ran).toEqual({ code: 0, stdout: "from the folder", stderr: "" });
});

describe("limit: a thread past 120 seconds", () => {
	test("is stopped and counts as failed when its script never ends", async () => {
		const script = fixture(
			`import { writeFileSync } from "node:fs";
writeFileSync(process.argv[2], "started");
setInterval(() => {}, 1000);`,
		);
		const started = `${script}.started`;
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const running = runScript(script, [started]);
		await vi.waitFor(() => expect(existsSync(started)).toBe(true), 10_000);
		await vi.advanceTimersByTimeAsync(120_000);
		expect((await running).code).not.toBe(0);
	});

	test("counts as failed when it is stopped before its script starts", async () => {
		const script = fixture("setInterval(() => {}, 1000);");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const running = runScript(script, []);
		await vi.advanceTimersByTimeAsync(120_000);
		expect((await running).code).not.toBe(0);
	});
});
