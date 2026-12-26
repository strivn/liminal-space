// Like and Dislike toggles
import type {
	FeedbackChange,
	FeedbackChoice,
} from "../../shared/owner-protocol.ts";
import { railToggles } from "./buttons.ts";
import { jakartaToday } from "./days.ts";
import type { IconName } from "./icons.ts";
import { createMarksStore } from "./marks.ts";
import type { Sender } from "./owner.ts";
import type { Entry, FeedbackMarks } from "./types.ts";

export type FeedbackBoard = {
	toggles: (entry: Entry) => HTMLElement;
	replace: (fresh: FeedbackMarks) => void;
};

const FEEDBACK_TOGGLES: {
	mark: FeedbackChoice;
	icon: IconName;
	name: string;
}[] = [
	{ mark: "like", icon: "heart", name: "Like" },
	{ mark: "dislike", icon: "thumbs-down", name: "Dislike" },
];

export function createFeedbackBoard(
	marks: FeedbackMarks,
	sender: Sender,
	notice: (text: string) => void,
): FeedbackBoard {
	const views: (() => void)[] = [];

	function redraw() {
		for (const showPressed of views) showPressed();
	}

	const store = createMarksStore({
		marks: marks,
		route: "feedback",
		sender: sender,
		notice: notice,
		errorLabel: "A like or dislike not drawn:",
		afterRollBack: redraw,
	});

	function press(id: string, mark: FeedbackChoice) {
		const today = jakartaToday(new Date());
		const kept = marks[id]?.mark === mark ? null : mark;
		if (kept === null) delete marks[id];
		else marks[id] = { mark: kept, date: today };
		const change: FeedbackChange = { id: id, mark: kept, date: today };
		store.send(id, change);
		redraw();
	}

	function toggles(entry: Entry) {
		const feedbackToggles = FEEDBACK_TOGGLES.map((toggle) => ({
			icon: toggle.icon,
			name: toggle.name,
			pressed: () => marks[entry.id]?.mark === toggle.mark,
			press: () => press(entry.id, toggle.mark),
		}));
		return railToggles(feedbackToggles, views);
	}

	function replace(fresh: FeedbackMarks) {
		store.replace(fresh);
		redraw();
	}

	return { toggles: toggles, replace: replace };
}
