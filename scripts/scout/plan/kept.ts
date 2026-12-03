import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errorCode, isJsonObject } from "../../../shared/narrow.ts";
import { cacheFolder } from "../../lib/cli.ts";

const CACHE = cacheFolder();

export function readKept(name: string): Record<string, unknown> {
	const file = join(CACHE, name);
	if (!existsSync(file)) {
		return {};
	}
	try {
		const data: unknown = JSON.parse(readFileSync(file, "utf8"));
		if (isJsonObject(data)) {
			return data;
		}
	} catch {
		// Reported below
	}
	console.error(`search.ts: ${file} doesn't load; this run goes on without it`);
	return {};
}

export function writeKept(
	name: string,
	data: Record<string, unknown>,
): boolean {
	const file = join(CACHE, name);
	// Write beside, then rename
	const partial = `${file}.partial`;
	try {
		mkdirSync(CACHE, { recursive: true });
		writeFileSync(partial, `${JSON.stringify(data, null, 1)}\n`);
		renameSync(partial, file);
		return true;
	} catch (error) {
		console.error(`search.ts: can't write ${file} (${errorCode(error)})`);
		return false;
	}
}
