import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = dirname(
	dirname(dirname(realpathSync(fileURLToPath(import.meta.url)))),
);

export function cacheFolder(): string {
	return process.env.LIMINAL_CACHE || join(REPO, ".cache");
}

export type Fail = (message: string) => never;

export function failer(script: string): Fail {
	return (message) => {
		console.error(`${script}: ${message}`);
		process.exit(1);
	};
}
