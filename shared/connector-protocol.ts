import type { JsonObject } from "./narrow.ts";
import { MAX_DOI_CHARS, type PaperClaim } from "./paper-claim.ts";

export type AddPayload =
	| { papers: string[]; metadata?: PaperClaim[] }
	| { links: JsonObject[] };
export type AddKind = "papers" | "links";
export type AddStatus = "queued" | "running" | "done" | "failed";

export type AddItemResult = {
	id: string;
	outcome: "added" | "already there" | "failed";
	reason?: string;
};
export type AddResult = { items: AddItemResult[] };

export type AddRequest = {
	id: string;
	kind: AddKind;
	payload: AddPayload;
	status: AddStatus;
	created: string;
	finished: string | null;
	result: AddResult | null;
};

export type QueuedAnswer = {
	requests: { id: string; kind: AddKind; payload: AddPayload }[];
};
export type RequestUpdate = {
	id: string;
	status: "running" | "done" | "failed";
	result?: AddResult;
};

export const MAX_PAPERS_PER_CALL = 10;
export const MAX_LINKS_PER_CALL = 5;
export const MAX_QUEUED_REQUESTS = 30;
export const MAX_MCP_BODY_BYTES = 65_536;
export const MAX_REQUEST_UPDATE_BYTES = 65_536;
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26"];

const MAX_DOI_ID_CHARS = "doi:".length + MAX_DOI_CHARS;

export function isDoiId(id: string): boolean {
	return (
		/^doi:10\.[^\s\p{Cc}]+\/[^\s\p{Cc}]+$/u.test(id) &&
		id.length <= MAX_DOI_ID_CHARS
	);
}
