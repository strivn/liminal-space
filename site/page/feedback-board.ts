// OK, Like and Dislike toggles
import type {
	Feedback,
	FeedbackChange,
	FeedbackMark,
} from "../../shared/owner-protocol.ts";
import { jakartaToday } from "./days.ts";
import { railToggles } from "./icons.ts";
import { type Sender, sendOrRollBack } from "./owner.ts";
import { takeSiteState } from "./state.ts";
import type { Entry, FeedbackMarks } from "./types.ts";

export type FeedbackBoard = {
	toggles: (entry: Entry) => HTMLElement;
	replace: (fresh: FeedbackMarks) => void;
};

const FEEDBACK_TOGGLES: { mark: Feedback; name: string }[] = [
	{ mark: "ok", name: "OK" },
	{ mark: "like", name: "Like" },
	{ mark: "dislike", name: "Dislike" },
];

// Copies marks without a prototype
function copyMarks(marks: FeedbackMarks): FeedbackMarks {
	const copy: FeedbackMarks = Object.create(null);
	for (const id of Object.keys(marks)) {
		const mark = marks[id];
		if (mark !== undefined) copy[id] = { mark: mark.mark, date: mark.date };
	}
	return copy;
}

export function createFeedbackBoard(
	saved: FeedbackMarks,
	sender: Sender,
	notice: (text: string) => void,
): FeedbackBoard {
	// Page marks and site marks
	let marks = copyMarks(saved);
	let siteMarks = copyMarks(saved);
	const views: (() => void)[] = [];

	function redraw() {
		for (const showPressed of views) showPressed();
	}

	// Roll back a refused mark
	function send(id: string) {
		const current = marks[id];
		let mark: Feedback | null = null;
		if (current !== undefined) mark = current.mark;
		const change: FeedbackChange = {
			id: id,
			mark: mark,
			date: jakartaToday(new Date()),
		};
		sendOrRollBack(
			sender,
			"feedback",
			id,
			change,
			{
				stored: () => {
					// The site now holds this
					delete siteMarks[id];
					if (change.mark !== null)
						siteMarks[id] = { mark: change.mark, date: change.date };
				},
				superseded: () => sender.pending("feedback", id),
				rollBack: () => {
					delete marks[id];
					const siteMark = siteMarks[id];
					if (siteMark !== undefined)
						marks[id] = { mark: siteMark.mark, date: siteMark.date };
					redraw();
				},
			},
			notice,
			"A like or dislike not drawn:",
		);
	}

	function press(id: string, mark: Feedback) {
		const current = marks[id];
		if (current !== undefined && current.mark === mark) {
			delete marks[id];
		} else {
			const pressed: FeedbackMark = {
				mark: mark,
				date: jakartaToday(new Date()),
			};
			marks[id] = pressed;
		}
		send(id);
		redraw();
	}

	function toggles(entry: Entry) {
		const feedbackToggles = FEEDBACK_TOGGLES.map((toggle) => ({
			icon: toggle.mark,
			name: toggle.name,
			pressed: () => {
				const current = marks[entry.id];
				return current !== undefined && current.mark === toggle.mark;
			},
			press: () => press(entry.id, toggle.mark),
		}));
		const group = railToggles(feedbackToggles, views);
		// Hairline divides OK and Like
		group.classList.add("entry__rail-group--divided");
		return group;
	}

	function replace(fresh: FeedbackMarks) {
		marks = takeSiteState(
			fresh,
			marks,
			(id) => sender.pending("feedback", id),
			(mark) => ({ mark: mark.mark, date: mark.date }),
		);
		siteMarks = copyMarks(fresh);
		redraw();
	}

	return { toggles: toggles, replace: replace };
}
