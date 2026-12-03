import { isJsonObject } from "./narrow.ts";

export type NotifyKind = "digest" | "reminder";
export type NotifyPayload = { kind: NotifyKind; line: string; badge: number };
export const NOTIFY_TITLE = "Liminal Space";

export function notifyPayloadOf(data: unknown): NotifyPayload | null {
	if (
		!isJsonObject(data) ||
		(data.kind !== "digest" && data.kind !== "reminder") ||
		typeof data.line !== "string" ||
		typeof data.badge !== "number" ||
		!Number.isInteger(data.badge) ||
		data.badge < 0
	) {
		return null;
	}
	return { kind: data.kind, line: data.line, badge: data.badge };
}
