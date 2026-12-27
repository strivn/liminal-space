import assert from "node:assert/strict";
import { test } from "vitest";
import { d1Over, migratedDatabase } from "../fixtures/worker-in-node.ts";
import { countedDb, noCost } from "../support/counted-db.ts";

test("every statement, alone or in a batch, adds its rows read and written to the cost", async () => {
	const cost = noCost();
	const db = countedDb(d1Over(migratedDatabase()), cost);
	const mark = "INSERT INTO read_state VALUES (?, 'paper', '2026-11-05')";
	await db.run(mark, "a");
	assert.deepEqual(cost, { queries: 1, rowsRead: 0, rowsWritten: 1 });
	await db.batch([[mark, "b"], ["SELECT entry_id FROM read_state"]]);
	assert.deepEqual(cost, { queries: 3, rowsRead: 2, rowsWritten: 2 });
});
