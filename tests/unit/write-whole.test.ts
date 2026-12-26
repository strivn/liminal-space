import assert from "node:assert/strict";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { writeWhole } from "../../scripts/lib/write-whole.ts";
import { removeTempFolders, tempFolder } from "../support/run-script.ts";

afterAll(removeTempFolders);

test("A file that can't be replaced leaves no temporary file behind", () => {
	const folder = tempFolder("liminal-unit-write-whole-");
	// A folder can't be replaced
	mkdirSync(join(folder, "digests.js"));
	assert.throws(() => writeWhole(join(folder, "digests.js"), "new"));
	assert.deepEqual(readdirSync(folder), ["digests.js"]);
});
