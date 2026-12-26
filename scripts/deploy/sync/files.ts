import { randomBytes } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { errorCode } from "../../../shared/narrow.ts";
import { SyncFailure } from "../site-requests.ts";

// Write temp file, then rename
export function replaceFile(path: string, content: Buffer | string) {
	// wx refuses existing paths
	const temporary = join(
		dirname(path),
		`.${basename(path)}.${randomBytes(8).toString("hex")}.tmp`,
	);
	try {
		writeFileSync(temporary, content, { flag: "wx" });
		renameSync(temporary, path);
	} catch (error) {
		// EEXIST means someone else's file
		if (errorCode(error) !== "EEXIST") {
			rmSync(temporary, { force: true });
		}
		throw new SyncFailure(`couldn't write ${path}: ${errorCode(error)}`);
	}
}
