import { randomBytes } from "node:crypto";
import {
	appendFileSync,
	chmodSync,
	existsSync,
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
import {
	type DigestLine,
	readLines,
	UnloadedLine,
} from "../../shared/digest-lines.ts";
import {
	errorCode,
	isJsonObject,
	type JsonObject,
} from "../../shared/narrow.ts";
import type { Fail } from "../lib/cli.ts";

type DigestsFile = { lines: string[]; digests: DigestLine[] };

export type PlacedEntry = { index: number; date: string; entry: JsonObject };

type Wording = {
	unreadable: (line: number, problem: string) => string;
	notWritten: (path: string, code: string | undefined) => string;
};

export function readDigests(
	file: string,
	stop: (lineNumber: number, problem: string) => never,
): DigestsFile {
	const text = readFileSync(file, "utf8");
	const digests = readLines(text);
	for (const line of digests) {
		if (line.problem !== undefined) {
			stop(line.number, line.problem);
		}
	}
	return { lines: text.split("\n"), digests: digests };
}

// Skips anything without entries
export function entriesIn(digests: DigestLine[]): PlacedEntry[] {
	return digests.flatMap(({ number, digest }) => {
		if (!isJsonObject(digest) || !Array.isArray(digest.entries)) {
			return [];
		}
		const date = typeof digest.date === "string" ? digest.date : "";
		return digest.entries
			.filter(isJsonObject)
			.map((entry) => ({ index: number - 1, date: date, entry: entry }));
	});
}

// Throws at a broken line
export function* loadedLines(text: string) {
	for (const { number, digest, problem } of readLines(text)) {
		if (problem !== undefined) {
			throw new UnloadedLine(number, problem);
		}
		if (!isJsonObject(digest) || !Array.isArray(digest.entries)) {
			throw new UnloadedLine(number, "doesn't load (entries must be a list)");
		}
		const entries: unknown[] = digest.entries;
		yield { number: number, date: digest.date, entries: entries };
	}
}

export function openDigests(
	file: string,
	fail: Fail,
	wording: Partial<Wording> = {},
) {
	if (!existsSync(file)) {
		fail(`${file} doesn't exist`);
	}
	const {
		unreadable = (line, problem) => `line ${line} of ${file} ${problem}`,
		notWritten = (path, code) =>
			`${path} not written: ${code ?? "unknown error"}`,
	} = wording;
	const read = readDigests(file, (line, problem) =>
		fail(unreadable(line, problem)),
	);
	return {
		entries: entriesIn(read.digests),
		save(changedLines: Set<number>) {
			if (changedLines.size > 0) {
				writeChangedLines(file, read, changedLines, (path, code) =>
					fail(notWritten(path, code)),
				);
			}
		},
	};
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

type DigestIds = { arxiv: Set<string>; other: Set<string> };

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
	for (const { number, digest } of read.digests) {
		const index = number - 1;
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
