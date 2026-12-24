// Asks Claude over a stream
import type { AskRefusal } from "../../shared/owner-protocol.ts";
import { failureOf, postChange, SIGNED_OUT } from "./owner.ts";

type AskOutcome =
	| { ok: true; text: string }
	| { ok: false; refusal: AskRefusal | "answering" | "signedOut" }
	| { ok: false; refusal: "broke"; text: string };

const REFUSAL_BY_STATUS: Record<number, AskRefusal> = {
	503: "notSetUp",
	402: "budget",
	502: "failed",
};

export async function askClaude(
	entryId: string,
	threadId: string,
	onText: (soFar: string) => void,
): Promise<AskOutcome> {
	const response = await postChange(
		"ask",
		JSON.stringify({ entryId: entryId, threadId: threadId }),
	);
	if (response === null) return { ok: false, refusal: "broke", text: "" };
	if (failureOf(response) === SIGNED_OUT)
		return { ok: false, refusal: "signedOut" };
	if (response.status === 409) return { ok: false, refusal: "answering" };
	if (response.status !== 200 || response.body === null) {
		return {
			ok: false,
			refusal: REFUSAL_BY_STATUS[response.status] || "failed",
		};
	}

	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = "";
	try {
		for (;;) {
			// biome-ignore lint/performance/noAwaitInLoops: a stream reads in order
			const piece = await reader.read();
			if (piece.done) break;
			text += decoder.decode(piece.value, { stream: true });
			onText(text);
		}
		text += decoder.decode();
	} catch {
		return { ok: false, refusal: "broke", text: text };
	}
	if (text.trim() === "") return { ok: false, refusal: "failed" };
	return { ok: true, text: text };
}
