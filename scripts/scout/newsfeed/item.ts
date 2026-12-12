import { decodeHTML } from "entities";
import { isUsableDescription } from "../../../shared/entry-checks.ts";
import { isJsonObject } from "../../../shared/narrow.ts";
import { stripTags } from "../../lib/html.ts";
import { request } from "../../lib/http.ts";

export const WINDOW_MS = 48 * 3600 * 1000;

export type Source = {
	name: string;
	kind: "feed" | "lesswrong" | "page" | "openrouter";
	type: string;
	url: string;
	// Page sources only
	links?: string;
	// OpenRouter sources only
	providers?: string[];
	view?: "frontpage" | "offFrontpage";
	categories?: string[];
	excludeCategories?: string[];
	excludeLanguages?: string[];
	tags?: string[];
	// LessWrong sources only
	minKarma?: number;
	// Per outlet, not per source
	max?: number;
	timeoutMs?: number;
};

export type Item = {
	title: string;
	url: string;
	at: Date;
	authors: string[];
	description: string;
	categories: string[];
	// Feed sources only
	language?: string;
	// LessWrong sources only
	karma?: number;
};

export class ReadProblem extends Error {}

export function list(value: unknown): unknown[] {
	if (Array.isArray(value)) {
		return value;
	}
	if (value === undefined) {
		return [];
	}
	return [value];
}

export function rawText(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}
	if (isJsonObject(value) && typeof value["#text"] === "string") {
		return value["#text"];
	}
	if (Array.isArray(value)) {
		return rawText(value[0]);
	}
	return "";
}

export function markupToText(text: string): string {
	const withoutMarkup = stripTags(text, " ");
	return decodeHTML(decodeHTML(withoutMarkup)).replace(/\s+/g, " ").trim();
}

export function plainText(value: unknown): string {
	return markupToText(rawText(value));
}

function bodyText(value: unknown): string {
	const html = rawText(value);
	const paragraphs = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)];
	if (paragraphs.length === 0) {
		return markupToText(html);
	}
	return paragraphs
		.map((match) => markupToText(match[1] || ""))
		.filter((text) => text !== "")
		.join(" ");
}

export function usableDescription(fields: unknown[]): string {
	for (const field of fields) {
		const text = bodyText(field);
		if (isUsableDescription(text)) {
			return text;
		}
	}
	return "";
}

export function authorNames(values: unknown[]): string[] {
	const names: string[] = [];
	for (const value of values) {
		let text = plainText(value);
		if (isJsonObject(value) && value.name !== undefined) {
			text = plainText(value.name);
		}
		for (const name of text.split(/\s*,\s*|\s+and\s+/)) {
			if (name !== "") {
				names.push(name);
			}
		}
	}
	return names;
}

export async function download(
	url: string,
	timeoutMs?: number,
): Promise<string> {
	let options = {};
	if (timeoutMs !== undefined) {
		options = { timeoutMs: timeoutMs };
	}
	const answer = await request(url, options);
	if ("problem" in answer) {
		throw new ReadProblem(answer.problem);
	}
	if (!answer.ok) {
		throw new ReadProblem(`answered HTTP ${answer.status}`);
	}
	return answer.text();
}
