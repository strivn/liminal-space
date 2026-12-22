import { randomBytes } from "node:crypto";
import {
	appendFileSync,
	chmodSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { normalizeId } from "../../shared/arxiv-id.ts";
import { cleanEntry } from "../../shared/clean-text.ts";
import { readLines } from "../../shared/entry-checks.ts";
import { errorCode } from "../../shared/narrow.ts";

export type ParsedLine = { index: number; digest: unknown };

export type DigestsFile = { lines: string[]; digests: ParsedLine[] };

export function readDigests(
	file: string,
	stop: (lineNumber: number, problem: string) => never,
): DigestsFile {
	const text = readFileSync(file, "utf8");
	const digests: ParsedLine[] = [];
	for (const line of readLines(text)) {
		if (line.problem !== undefined) {
			stop(line.number, line.problem);
		}
		digests.push({ index: line.number - 1, digest: line.digest });
	}
	return { lines: text.split("\n"), digests: digests };
}

export function readDigestsText(file: string): string {
	try {
		return readFileSync(file, "utf8");
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			return "";
		}
		throw error;
	}
}

export function digestLine(date: string, entries: unknown[]): string {
	return `digest(${JSON.stringify({ date: date, entries: entries })});`;
}

export function appendDigestLine(
	file: string,
	date: string,
	entries: unknown[],
): void {
	// Avoid joining an unterminated line
	let lineBreak = "";
	const current = readDigestsText(file);
	if (current.length > 0 && !current.endsWith("\n")) {
		lineBreak = "\n";
	}
	const line = digestLine(date, entries.map(cleanEntry));
	appendFileSync(file, `${lineBreak}${line}\n`);
}

export type DigestIds = { arxiv: Set<string>; other: Set<string> };

// Escaped quotes can't fake keys
export function idsInText(text: string): DigestIds {
	const arxiv = new Set<string>();
	for (const match of text.matchAll(/"id"\s*:\s*"arxiv:([^"]+)"/g)) {
		if (match[1] !== undefined) {
			arxiv.add(normalizeId(match[1]));
		}
	}
	const other = new Set<string>();
	for (const match of text.matchAll(/"id"\s*:\s*"((?:doi|url):[^"]*)"/g)) {
		if (match[1] !== undefined) {
			other.add(match[1]);
		}
	}
	return { arxiv: arxiv, other: other };
}

export function writeChangedLines(
	file: string,
	read: DigestsFile,
	changedLines: Set<number>,
	stop: (realPath: string, code: string | undefined) => never,
) {
	for (const { index, digest } of read.digests) {
		if (changedLines.has(index)) {
			read.lines[index] = `digest(${JSON.stringify(digest)});`;
		}
	}
	// Temp file, then rename
	const real = realpathSync(file);
	// wx refuses existing paths
	const temporary = join(
		dirname(real),
		`.${basename(real)}.${randomBytes(8).toString("hex")}.tmp`,
	);
	try {
		const mode = statSync(real).mode & 0o777;
		writeFileSync(temporary, read.lines.join("\n"), { flag: "wx", mode: mode });
		// Umask strips bits; chmod restores
		chmodSync(temporary, mode);
		renameSync(temporary, real);
	} catch (error) {
		// EEXIST means someone else's file
		if (errorCode(error) !== "EEXIST") {
			rmSync(temporary, { force: true });
		}
		stop(real, errorCode(error));
	}
}
