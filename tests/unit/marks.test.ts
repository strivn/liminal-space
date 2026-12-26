// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { createFeedbackBoard } from "../../site/page/feedback-board.ts";
import {
	createSender,
	type Sender,
	UNREACHABLE,
} from "../../site/page/owner.ts";
import { createReadBoard } from "../../site/page/read-board.ts";
import type { FeedbackMarks, ReadState } from "../../site/page/types.ts";

const DATE = "2026-09-20";

function readBoard(id: string, sender: Sender, notice: (text: string) => void) {
	const marks: ReadState = Object.create(null);
	const none = () => {};
	const board = createReadBoard(marks, sender, notice, none, none);
	return {
		press: (which: "first" | "second") =>
			board.press(id, which === "first" ? "abstract" : "paper"),
		shown: () => {
			const depth = marks[id]?.depth;
			if (depth === undefined) return null;
			return depth === "abstract" ? "first" : "second";
		},
		siteHoldsFirst: () => {
			const fresh: ReadState = Object.create(null);
			fresh[id] = { depth: "abstract", date: DATE };
			board.replace(fresh);
		},
	};
}

function likeBoard(id: string, sender: Sender, notice: (text: string) => void) {
	const board = createFeedbackBoard(Object.create(null), sender, notice);
	const toggles = board.toggles({ id: id, type: "news", title: "News" });
	const [like, dislike] = toggles.querySelectorAll("button");
	const isPressed = (button: HTMLButtonElement | undefined) =>
		button?.getAttribute("aria-pressed") === "true";
	return {
		press: (which: "first" | "second") =>
			(which === "first" ? like : dislike)?.click(),
		shown: () => {
			if (isPressed(like)) return "first";
			return isPressed(dislike) ? "second" : null;
		},
		siteHoldsFirst: () => {
			const fresh: FeedbackMarks = Object.create(null);
			fresh[id] = { mark: "like", date: DATE };
			board.replace(fresh);
		},
	};
}

// Answers each save when told
function heldSaves() {
	const waiting: ((response: Response) => void)[] = [];
	vi.stubGlobal(
		"fetch",
		() => new Promise<Response>((resolve) => waiting.push(resolve)),
	);
	return async (status: number) => {
		await vi.waitFor(() => expect(waiting).not.toHaveLength(0));
		waiting.shift()?.(new Response("{}", { status: status }));
		await new Promise((resolve) => setImmediate(resolve));
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe.each([
	{ name: "a read mark", boardOf: readBoard },
	{ name: "a like or dislike", boardOf: likeBoard },
])("$name", ({ boardOf }) => {
	function open(id = "arxiv:2601.00001") {
		const answer = heldSaves();
		const notices: string[] = [];
		const board = boardOf(id, createSender(), (text) => notices.push(text));
		return { ...board, answer, notices };
	}

	test("shows at once, and a refused save puts the old one back and says so", async () => {
		const { press, shown, siteHoldsFirst, answer, notices } = open();
		siteHoldsFirst();
		press("second");
		expect(shown()).toBe("second");
		await answer(500);
		expect(shown()).toBe("first");
		expect(notices).toEqual([`Not saved: ${UNREACHABLE}`]);
	});

	test("pressed again while the first save is on its way ends as pressed last", async () => {
		const { press, shown, answer } = open();
		press("first");
		press("second");
		await answer(500);
		expect(shown()).toBe("second");
		await answer(200);
		expect(shown()).toBe("second");
	});

	test("refused after an earlier press was saved goes back to the saved one", async () => {
		const { press, shown, answer } = open();
		press("first");
		press("second");
		await answer(200);
		await answer(500);
		expect(shown()).toBe("first");
	});

	test("is not overwritten by newer data that arrives during its save", async () => {
		const { press, shown, siteHoldsFirst, answer } = open();
		press("second");
		siteHoldsFirst();
		expect(shown()).toBe("second");
		await answer(500);
		expect(shown()).toBe("first");
	});

	test("cleared on an entry named __proto__ stays cleared after a refused press", async () => {
		const { press, shown, siteHoldsFirst, answer } = open("__proto__");
		siteHoldsFirst();
		press("first");
		await answer(200);
		press("second");
		await answer(500);
		expect(shown()).toBeNull();
	});
});
