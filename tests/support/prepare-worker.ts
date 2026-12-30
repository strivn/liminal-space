// Writes options, migrates a database
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import {
	unstable_getMiniflareWorkerOptions as miniflareOptions,
	unstable_splitSqlQuery as splitSql,
} from "wrangler";
import { databaseIn, optionsIn, ROOT, readOptions } from "./site-worker.ts";

const folder = process.argv[2];
if (folder === undefined) throw new Error("usage: prepare-worker.ts <folder>");

const { workerOptions } = miniflareOptions(join(ROOT, "wrangler.jsonc"));
writeFileSync(optionsIn(folder), JSON.stringify(workerOptions));

const miniflare = new Miniflare(
	convertV4MiniflareOptions({
		modules: true,
		script: "export default {}",
		d1Databases: readOptions(folder).d1Databases,
		resourcePersistencePath: databaseIn(folder),
	}),
);
const db = await miniflare.getD1Database("DB");
const migrations = join(ROOT, "worker", "migrations");
for (const name of readdirSync(migrations).sort()) {
	const sql = readFileSync(join(migrations, name), "utf8");
	await db.batch(splitSql(sql).map((statement) => db.prepare(statement)));
}
await miniflare.dispose();
