import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { readOutcomes } from "../../scripts/lib/add-outcomes.ts";

const FOLDER = mkdtempSync(join(tmpdir(), "liminal-unit-add-outcomes-"));
afterAll(() => {
	rmSync(FOLDER, { recursive: true, force: true });
});

test("A line that is cut off or has the wrong shape is skipped, and the lines around it count", () => {
	const file = join(FOLDER, "outcomes.jsonl");
	const unusable = [
		"5",
		"null",
		'{"outcome":"added"}',
		'{"id":7,"outcome":"added"}',
		'{"id":null,"outcome":"added"}',
		'{"id":"a","outcome":"pushed"}',
		'{"id":"a","outcome":"failed"}',
		'{"id":"a","outcome":"failed","reason":{"text":"x"}}',
	];
	const lines = [
		'{"id":"a","outcome":"added"}',
		...unusable,
		'{"id":"b","outcome":"failed","reason":"not found","extra":"x"}',
		'{"id":"c","outcome":"ad',
	];
	writeFileSync(file, lines.join("\n"));
	expect(readOutcomes(file)).toEqual([
		{ id: "a", outcome: "added" },
		{ id: "b", outcome: "failed", reason: "not found" },
	]);
});
