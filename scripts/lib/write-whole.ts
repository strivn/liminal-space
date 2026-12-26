import { randomBytes } from "node:crypto";
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { errorCode } from "../../shared/narrow.ts";

// Write temp file, then rename
export function writeWhole(
	path: string,
	content: Buffer | string,
	mode?: number,
): void {
	const temporary = join(
		dirname(path),
		`.${basename(path)}.${randomBytes(8).toString("hex")}.tmp`,
	);
	try {
		// wx refuses existing paths
		writeFileSync(temporary, content, { flag: "wx", mode: mode });
		if (mode !== undefined) {
			// Umask strips bits; chmod restores
			chmodSync(temporary, mode);
		}
		renameSync(temporary, path);
	} catch (error) {
		// EEXIST means someone else's file
		if (errorCode(error) !== "EEXIST") {
			rmSync(temporary, { force: true });
		}
		throw error;
	}
}
