// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { CommentStore } from "../../site/page/comment-board.ts";
import { createSaves } from "../../site/page/comments/saves.ts";
import { commentsOf } from "../../site/page/comments.ts";
import { UNREACHABLE } from "../../site/page/owner.ts";
import type { AllComments, Thread } from "../../site/page/types.ts";

const ENTRY_ID = "arxiv:2601.00001";

const threadOf = (id: string, text: string): Thread => ({
	id,
	field: "abstract",
	passage: "the model",
	occurrence: 1,
	highlight: true,
	comments: [
		{ id: `${id}-c`, text, created: "2026-09-27T16:20:00Z", edited: null },
	],
});

function openSaves(...threads: Thread[]) {
	const store: CommentStore = {
		memory: { [ENTRY_ID]: structuredClone(threads) },
		warnings: new Map(),
		asks: new Map(),
		views: new Map(),
		unfolded: new Set(),
		openThreads: new Set(),
	};
	const answers: ((failure: typeof UNREACHABLE | null) => void)[] = [];
	const saves = createSaves({
		store,
		sender: {
			send: () => new Promise((resolve) => answers.push(resolve)),
			pending: () => answers.length > 0,
			moves: () => 0,
		},
		notice: () => {},
		drawEntry: () => {},
		askAbout: async () => {},
	});
	return { store, saves, answers };
}

const textsIn = (all: AllComments) =>
	all[ENTRY_ID]?.flatMap((thread) => thread.comments.map((each) => each.text));

test("an edit on its way to the site is kept when an older copy of the comments arrives", () => {
	const { saves } = openSaves(threadOf("t1", "old words"));
	saves.saveDraft(
		ENTRY_ID,
		{ kind: "edit", threadId: "t1", commentId: "t1-c", text: "" },
		"new words",
	);
	const merged = saves.mergeInto({ [ENTRY_ID]: [threadOf("t1", "old words")] });
	expect(textsIn(merged)).toEqual(["new words"]);
});

test("a comment whose delete is on its way stays deleted when an older copy of the comments arrives", () => {
	const deleted = threadOf("t1", "delete me");
	const { saves } = openSaves(deleted, threadOf("t2", "keep me"));
	saves.deleteComment(ENTRY_ID, deleted, 0);
	const merged = saves.mergeInto({
		[ENTRY_ID]: [deleted, threadOf("t2", "keep me")],
	});
	expect(textsIn(merged)).toEqual(["keep me"]);
});

test("a highlight whose removal is refused returns to its place among the threads", async () => {
	const { saves, store, answers } = openSaves(
		threadOf("t1", "first"),
		threadOf("t2", "second"),
	);
	saves.removeHighlight(ENTRY_ID, "t1");
	expect(textsIn(store.memory)).toEqual(["second"]);
	answers[0]?.(UNREACHABLE);
	await expect.poll(() => textsIn(store.memory)).toEqual(["first", "second"]);
});

test("security: an entry id that is __proto__ stays an ordinary key when comments arrive again", () => {
	const { saves } = openSaves();
	const words = JSON.stringify([threadOf("t1", "words")]);
	const fresh = commentsOf(JSON.parse(`{"__proto__":${words}}`));
	const merged = saves.mergeInto(fresh);
	expect(Object.keys(merged)).toEqual(["__proto__"]);
	expect(Object.getPrototypeOf(merged)).toBeNull();
});
