import { isJsonObject } from "./narrow.ts";
import { type Check, problemsIn } from "./problems.ts";

export type EntryOpenAlex = {
	topics: OpenAlexTopic[];
	keywords: string[];
};
export type OpenAlexTopic = { name: string; field: string; score: number };

export const OPENALEX_CAPS = { topics: 10, keywords: 20, text: 200 };

function isText(value: unknown) {
	return (
		typeof value === "string" &&
		value.trim() !== "" &&
		value.length <= OPENALEX_CAPS.text
	);
}

function topicCheck(topic: unknown): Check {
	if (!isJsonObject(topic)) {
		return "openalex.topics must hold a name, a field and a score";
	}
	const { score } = topic;
	return [
		["name", "field"].map(
			(key) =>
				!isText(topic[key]) &&
				`openalex.topics ${key} must be text of up to ${OPENALEX_CAPS.text} characters`,
		),
		!(typeof score === "number" && score >= 0 && score <= 1) &&
			"openalex.topics score must be a number from 0 to 1",
	];
}

function topicsCheck(topics: unknown): Check {
	const { topics: cap } = OPENALEX_CAPS;
	if (!Array.isArray(topics) || topics.length === 0 || topics.length > cap) {
		return `openalex.topics must hold 1 to ${cap} topics`;
	}
	return topics.map(topicCheck);
}

function keywordsCheck(keywords: unknown): Check {
	const { keywords: cap, text } = OPENALEX_CAPS;
	if (!Array.isArray(keywords) || keywords.length > cap) {
		return `openalex.keywords must be a list of up to ${cap} keywords`;
	}
	return (
		!keywords.every(isText) &&
		`openalex.keywords must be text of up to ${text} characters`
	);
}

export function openalexProblems(value: unknown): string[] {
	if (!isJsonObject(value)) {
		return ["openalex must hold topics and keywords"];
	}
	const problems = problemsIn([
		topicsCheck(value.topics),
		keywordsCheck(value.keywords),
	]);
	return [...new Set(problems)];
}
