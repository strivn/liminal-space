import { readFileSync } from "node:fs";
import { errorCode } from "../../../shared/narrow.ts";
import { writeWhole } from "../../lib/write-whole.ts";
import { SyncFailure } from "../site-requests.ts";

export function readFile(path: string): Buffer {
	try {
		return readFileSync(path);
	} catch (error) {
		throw new SyncFailure(`can't read ${path} (${errorCode(error)})`);
	}
}

export function replaceFile(path: string, content: Buffer | string): void {
	try {
		writeWhole(path, content);
	} catch (error) {
		throw new SyncFailure(`couldn't write ${path}: ${errorCode(error)}`);
	}
}
