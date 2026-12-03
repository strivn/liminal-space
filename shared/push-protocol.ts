import type { JsonObject } from "./narrow.ts";

export const MAX_ENTRIES = 24;
export const MAX_BODY_BYTES = 1_000_000;
export type PushItem = { date: string; entry: JsonObject };

export type PushAnswer = { results: PushResult[] };
export type PushResult =
	| { id: string; outcome: "added" | "already there" }
	| { id: string; outcome: "filled"; fields: string[] }
	| { id: string | null; outcome: "refused"; problems: string[] };
