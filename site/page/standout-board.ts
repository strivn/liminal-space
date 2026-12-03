import type { StandoutChange } from "../../shared/owner-protocol.ts";
import { jakartaToday } from "./days.ts";
import { railToggles } from "./icons.ts";
import { type Sender, sendOrRollBack } from "./owner.ts";
import { SELECTED_TEXT } from "./selected.ts";
import { takeSiteState } from "./state.ts";
import type { Entry, Standouts } from "./types.ts";

export type StandoutBoard = {
	toggles: (entry: Entry) => HTMLElement;
	marks: () => Standouts;
	setNote: (id: string, note: string) => void;
	replace: (fresh: Standouts) => void;
	onChange: (listener: () => void) => void;
};

// Prototype-free, so __proto__ is safe
function copyMarks(marks: Standouts): Standouts {
	const copy: Standouts = Object.create(null);
	for (const id of Object.keys(marks)) {
		const mark = marks[id];
		if (mark !== undefined) copy[id] = { date: mark.date, note: mark.note };
	}
	return copy;
}

export function createStandoutBoard(
	saved: Standouts,
	sender: Sender,
	notice: (text: string) => void,
): StandoutBoard {
	let marks = copyMarks(saved);
	let siteMarks = copyMarks(saved);
	const views: (() => void)[] = [];
	const listeners: (() => void)[] = [];

	function changed() {
		for (const showPressed of views) showPressed();
		for (const listener of listeners) listener();
	}

	function send(id: string, change: StandoutChange, stored: () => void) {
		sendOrRollBack(
			sender,
			"standouts",
			id,
			change,
			{
				stored: stored,
				superseded: () => sender.pending("standouts", id),
				rollBack: () => {
					delete marks[id];
					const siteMark = siteMarks[id];
					if (siteMark !== undefined)
						marks[id] = { date: siteMark.date, note: siteMark.note };
					changed();
				},
			},
			notice,
			"A mark or note not saved:",
		);
	}

	function press(id: string) {
		const current = marks[id];
		const today = jakartaToday(new Date());
		const note = current?.note ?? "";
		const date = current?.date ? null : today;
		marks[id] = { date: date, note: note };
		send(id, { id: id, marked: date !== null, date: today }, () => {
			siteMarks[id] = { date: date, note: note };
		});
		changed();
	}

	function setNote(id: string, note: string) {
		const current = marks[id];
		if (current === undefined || current.date === null) return;
		if (current.note === note) return;
		current.note = note;
		send(id, { id: id, note: note }, () => {
			const site = siteMarks[id];
			if (site !== undefined) site.note = note;
		});
	}

	function toggles(entry: Entry) {
		const group = railToggles(
			[
				{
					icon: "shaped",
					name: SELECTED_TEXT.mark,
					pressed: () => marks[entry.id]?.date != null,
					press: () => press(entry.id),
				},
			],
			views,
		);
		return group;
	}

	function replace(fresh: Standouts) {
		marks = takeSiteState(
			fresh,
			marks,
			(id) => sender.pending("standouts", id),
			(mark) => ({ date: mark.date, note: mark.note }),
		);
		siteMarks = copyMarks(fresh);
		changed();
	}

	return {
		toggles: toggles,
		marks: () => marks,
		setNote: setNote,
		replace: replace,
		onChange: (listener) => {
			listeners.push(listener);
		},
	};
}
