// The Worker, straight on Miniflare
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DispatchFetch } from "miniflare";
import type { D1 } from "./cloud.ts";

export const ROOT = join(import.meta.dirname, "..", "..");

export type SiteWorker = {
	db: D1;
	origin(): Promise<string>;
	fetch: DispatchFetch;
	serve(site: string): Promise<void>;
	close(): Promise<void>;
};

// What Wrangler reads from wrangler.jsonc
type WorkerOptions = {
	bindings: Record<string, string>;
	assets: object;
	d1Databases: Record<string, { id: string }>;
};

export const optionsIn = (folder: string) => join(folder, "options.json");
export const databaseIn = (folder: string) => join(folder, "database");

export function readOptions(folder: string): WorkerOptions {
	return JSON.parse(readFileSync(optionsIn(folder), "utf8"));
}

// The folder global-setup.ts prepared
export function preparedFolder(): string {
	const folder = process.env.E2E_WORKER;
	if (folder === undefined) throw new Error("global-setup.ts has not run");
	return folder;
}

export async function startSiteWorker(
	bindings: Record<string, string>,
	site: string,
	database: string,
): Promise<SiteWorker> {
	// Loads slowly, so only here
	const { convertV4MiniflareOptions, Miniflare } = await import("miniflare");
	const prepared = preparedFolder();
	const bundle = join(prepared, "bundle");
	cpSync(databaseIn(prepared), database, { recursive: true });
	const worker = readOptions(prepared);
	const serving = (directory: string) =>
		convertV4MiniflareOptions({
			...worker,
			modulesRoot: bundle,
			modules: [{ type: "ESModule", path: join(bundle, "index.js") }],
			bindings: { ...worker.bindings, ...bindings },
			assets: { ...worker.assets, directory: directory },
			resourcePersistencePath: database,
		});
	const miniflare = new Miniflare(serving(site));
	return {
		db: await miniflare.getD1Database("DB"),
		origin: async () => (await miniflare.ready).origin,
		fetch: miniflare.dispatchFetch,
		serve: (directory) => miniflare.setOptions(serving(directory)),
		close: () => miniflare.dispose(),
	};
}
