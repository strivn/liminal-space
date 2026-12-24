import { vi } from "vitest";
import { createCommentBoard } from "../../site/page/comment-board.ts";
import { startStatusRegion } from "../../site/page/dom.ts";
import { renderEntry } from "../../site/page/entry.ts";
import { createFeedbackBoard } from "../../site/page/feedback-board.ts";
import { createSender } from "../../site/page/owner.ts";
import { createReadBoard } from "../../site/page/read-board.ts";
import { createStandoutBoard } from "../../site/page/standout-board.ts";
import { createTagBoard } from "../../site/page/tag-board.ts";
import { createTakeawayBoard } from "../../site/page/takeaway-board.ts";
import type { Entry, ReadState } from "../../site/page/types.ts";

// An entry drawn with the owner's buttons, added to the page
export function ownerEntry(entry: Entry) {
	vi.stubGlobal("matchMedia", (query: string) => ({
		matches: false,
		media: query,
		addEventListener: () => {},
		removeEventListener: () => {},
	}));
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response("{}", { status: 200 })),
	);
	startStatusRegion();
	const readState: ReadState = Object.create(null);
	const sender = createSender();
	const notice = () => {};
	const toggleViews: (() => void)[] = [];
	const readBoard = createReadBoard(
		readState,
		sender,
		notice,
		() => {
			for (const showPressed of toggleViews) showPressed();
		},
		() => {},
	);
	const article = renderEntry(entry, {
		readState: readState,
		onReadChange: (one, depth) => readBoard.press(one.id, depth),
		toggleViews: toggleViews,
		board: createCommentBoard({}, sender, notice, async () => true),
		tagBoard: createTagBoard(Object.create(null), sender, notice, () => {}),
		feedbackBoard: createFeedbackBoard(Object.create(null), sender, notice),
		standoutBoard: createStandoutBoard(Object.create(null), sender, notice),
		takeawayBoard: createTakeawayBoard(Object.create(null), sender, notice),
	});
	document.body.append(article);
	return article;
}
