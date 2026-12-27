import assert from "node:assert/strict";
import { test } from "vitest";
import { readMarks } from "../../scripts/scout/marks.ts";

function refuse(message: string): never {
	throw new Error(message);
}

test("The mark options given become the entry's fields, and those left out add none", () => {
	assert.deepEqual(
		readMarks(
			{
				pick: "surprise",
				"pick-source": "https://example.com/a",
				"ad-hoc": true,
			},
			refuse,
		),
		{ pick: "surprise", pick_source: "https://example.com/a", ad_hoc: true },
	);
	assert.deepEqual(readMarks({}, refuse), {});
});
