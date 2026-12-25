import type { JsonObject } from "../../../shared/narrow.ts";
import type { Db } from "../d1.ts";
import type { Env, RequestLog } from "../env.ts";

export type ToolAnswer = { text: string; isError: boolean };

export type ToolContext = {
	env: Env;
	db: Db;
	log: RequestLog;
};

export type Tool = {
	name: string;
	description: string;
	inputSchema: JsonObject;
	annotations?: { readOnlyHint: boolean };
	run: (args: JsonObject, context: ToolContext) => Promise<ToolAnswer>;
};

export class BadParams extends Error {}

export function answered(text: string): ToolAnswer {
	return { text: text, isError: false };
}

export function declined(text: string): ToolAnswer {
	return { text: text, isError: true };
}
