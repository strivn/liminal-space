// Fetch and store arXiv HTML
import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { errorCode, isJsonObject } from "../../../shared/narrow.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { request } from "../../lib/http.ts";

export const HTML_BASE = (
	process.env.ARXIV_HTML_BASE || CONSTANTS.arxivHtml
).replace(/\/+$/, "");

export const STORED_PAGE_MS = 24 * 3600 * 1000;

export type StoredPage = {
	status: number;
	finalUrl: string;
	text: string;
	storedAt: string;
};

type HtmlPage = { status: number; finalUrl: string; text: string };

let lastRequestEnded = 0;

export async function arxivHtml(
	id: string,
	delayMs: number,
): Promise<HtmlPage | { problem: string }> {
	const stored = readStoredPage(id);
	if (stored !== null) {
		return stored;
	}
	const waitMs = lastRequestEnded + delayMs - Date.now();
	if (waitMs > 0) {
		await pause(waitMs);
	}
	try {
		const answer = await request(`${HTML_BASE}/${id}`);
		if ("problem" in answer) {
			return { problem: answer.problem };
		}
		const page = {
			status: answer.status,
			finalUrl: answer.finalUrl,
			text: answer.text(),
		};
		if (page.status === 200 || page.status === 404) {
			storePage(id, { ...page, storedAt: new Date().toISOString() });
		}
		return page;
	} finally {
		lastRequestEnded = Date.now();
	}
}

export function isFound(page: HtmlPage): boolean {
	return page.status >= 200 && page.status < 300;
}

export function storeFolder(): string {
	const base = process.env.ARXIV_HTML_STORE || tmpdir();
	return join(base, "liminal-arxiv-html");
}

export function readStoredPage(
	id: string,
	now = Date.now(),
): StoredPage | null {
	const file = storeFile(id);
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return null;
	}
	const page = parsePage(text);
	if (page === null || !isFresh(page.storedAt, now)) {
		remove(file);
		return null;
	}
	return page;
}

function remove(file: string) {
	try {
		rmSync(file, { force: true });
	} catch {
		// left in place
	}
}

function storeFile(id: string) {
	return join(storeFolder(), `${id.replaceAll("/", "_")}.json`);
}

function parsePage(text: string): StoredPage | null {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return null;
	}
	if (
		!isJsonObject(data) ||
		typeof data.status !== "number" ||
		typeof data.finalUrl !== "string" ||
		typeof data.text !== "string" ||
		typeof data.storedAt !== "string"
	) {
		return null;
	}
	return {
		status: data.status,
		finalUrl: data.finalUrl,
		text: data.text,
		storedAt: data.storedAt,
	};
}

function isFresh(storedAt: string, now: number) {
	const stored = Date.parse(storedAt);
	if (Number.isNaN(stored)) {
		return false;
	}
	return now - stored < STORED_PAGE_MS;
}

// Write via temp file, rename
export function storePage(id: string, page: StoredPage): void {
	const file = storeFile(id);
	const temporary = `${file}.${process.pid}.tmp`;
	try {
		mkdirSync(storeFolder(), { recursive: true });
		writeFileSync(temporary, JSON.stringify(page));
		renameSync(temporary, file);
	} catch (error) {
		remove(temporary);
		console.error(
			`arxiv-html-store: could not keep ${id} (${errorCode(error)})`,
		);
	}
}
