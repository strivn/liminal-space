import type { JsonObject } from "../../../shared/narrow.ts";
import { OWNER_TEXT_CHARS } from "../../../shared/owner-protocol.ts";
import { proposeTakeaway as saveProposedTakeaway } from "../owner/store.ts";
import {
	BadParams,
	type Tool,
	type ToolAnswer,
	type ToolContext,
} from "./tool.ts";

const TAKEAWAY_APPS = ["claude.ai", "ChatGPT"];

async function proposeTakeaway(
	args: JsonObject,
	context: ToolContext,
): Promise<ToolAnswer> {
	const { db } = context;
	const id = args.id;
	const takeaway = args.takeaway;
	const question = args.question;
	const app = args.app;
	if (typeof id !== "string") {
		throw new BadParams("id must be an entry id");
	}
	if (app !== "claude.ai" && app !== "ChatGPT") {
		throw new BadParams('app must be "claude.ai" or "ChatGPT"');
	}
	if (typeof takeaway !== "string" || takeaway.trim() === "") {
		return {
			text: "The takeaway is empty: give the user's takeaway in their own words. Nothing was saved.",
			isError: true,
		};
	}
	if (typeof question !== "string" || question.trim() === "") {
		return {
			text: "The question is missing: give one recall question whose answer is the takeaway. Nothing was saved.",
			isError: true,
		};
	}
	if (takeaway.length > OWNER_TEXT_CHARS) {
		throw new BadParams(
			`the takeaway is too long: at most ${OWNER_TEXT_CHARS} characters`,
		);
	}
	if (question.length > OWNER_TEXT_CHARS) {
		throw new BadParams(
			`the recall question is too long: at most ${OWNER_TEXT_CHARS} characters`,
		);
	}
	const title = await saveProposedTakeaway(db, id, takeaway, question, app);
	if (title === null) {
		return {
			text: `No entry in the digests has the id "${id}". Give the id as search or get_digest shows it. Nothing was saved.`,
			isError: true,
		};
	}
	return {
		text: `Saved the takeaway on "${title}". It shows in the entry's Takeaway panel on the user's page.`,
		isError: false,
	};
}

export const proposeTakeawayTool: Tool = {
	name: "propose_takeaway",
	description:
		"Save the user's takeaway on one entry of their Liminal space digests, with one recall question whose answer is " +
		"the takeaway. The takeaway is the user's own sentence, in their words: ask them for it, point out what the " +
		"discussion settled that it misses, and draft the question. Call this only after the user agreed to both. Give " +
		"the entry's id as search, get_digest or the page's Copy shows it (arxiv:2507.11473, doi:..., url:...), and " +
		"the app this chat runs in. The takeaway shows in the entry's Takeaway panel on the user's page.",
	inputSchema: {
		type: "object",
		properties: {
			id: {
				type: "string",
				description: "the entry's id, such as arxiv:2507.11473",
			},
			takeaway: {
				type: "string",
				description: "the user's takeaway, in their own words",
			},
			question: {
				type: "string",
				description: "one recall question whose answer is the takeaway",
			},
			app: {
				type: "string",
				enum: TAKEAWAY_APPS,
				description:
					"the app this chat runs in: claude.ai for any Claude app, ChatGPT for ChatGPT",
			},
		},
		required: ["id", "takeaway", "question", "app"],
		additionalProperties: false,
	},
	run: proposeTakeaway,
};
