import { isJsonObject } from "./narrow.ts";

export type NotifyKind = "digest" | "reminder";
export type NotifyPayload = { kind: NotifyKind; line: string; badge: number };
export type ReplyPayload = { kind: "reply"; line: string; entryId: string };
export const NOTIFY_TITLE = "Liminal Space";

export function notifyPayloadOf(
	data: unknown,
): NotifyPayload | ReplyPayload | null {
	if (!isJsonObject(data) || typeof data.line !== "string") {
		return null;
	}
	if (
		data.kind === "reply" &&
		typeof data.entryId === "string" &&
		data.entryId !== ""
	) {
		return { kind: "reply", line: data.line, entryId: data.entryId };
	}
	if (
		(data.kind !== "digest" && data.kind !== "reminder") ||
		typeof data.badge !== "number" ||
		!Number.isInteger(data.badge) ||
		data.badge < 0
	) {
		return null;
	}
	return { kind: data.kind, line: data.line, badge: data.badge };
}

export type ReplyOutcome = "replied" | "failed";
export const REPLY_TEXT: Record<ReplyOutcome, string> = {
	replied: "Claude replied on",
	failed: "Claude couldn't answer on",
};
