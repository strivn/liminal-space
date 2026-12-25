import { railToggles } from "./buttons.ts";
import { jakartaToday } from "./days.ts";
import { withdraw } from "./dom.ts";
import { type Sender, sendOrRollBack, UNREACHABLE } from "./owner.ts";
import { SELECTED_TEXT } from "./selected.ts";
import { takeSiteState } from "./state.ts";
import type { Entry, Standouts } from "./types.ts";

export type StandoutBoard = {
	toggles: (entry: Entry) => HTMLElement;
	entryOf: (id: string) => Entry | undefined;
	marks: () => Standouts;
	setNote: (id: string, note: string) => void;
	warning: (id: string) => string | undefined;
	holdsUnsaved: () => boolean;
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
	// Unsaved notes, by entry
	const warnings = new Map<string, string>();
	// Unsaved notes of unmarked entries
	const shelved = new Map<string, { note: string; warning: string }>();
	let saving = 0;
	// Entries this page has drawn
	const drawn = new Map<string, Entry>();

	function changed() {
		for (const showPressed of views) showPressed();
		for (const listener of listeners) listener();
	}

	// A refused mark keeps note
	function rollBackMark(id: string) {
		const unsaved = warnings.has(id) ? marks[id]?.note : undefined;
		delete marks[id];
		const siteMark = siteMarks[id];
		if (siteMark !== undefined || unsaved !== undefined)
			marks[id] = {
				date: siteMark?.date ?? null,
				note: unsaved ?? siteMark?.note ?? "",
			};
		changed();
	}

	function press(id: string) {
		const current = marks[id];
		const today = jakartaToday(new Date());
		const date = current?.date ? null : today;
		const kept = date === null ? undefined : shelved.get(id);
		const note = kept?.note ?? current?.note ?? "";
		marks[id] = { date: date, note: note };
		sendOrRollBack(
			sender,
			"standouts",
			id,
			{ id: id, marked: date !== null, date: today },
			{
				stored: () => {
					const warning = warnings.get(id);
					const unsaved = warning !== undefined || kept !== undefined;
					siteMarks[id] = {
						date: date,
						note: unsaved ? (siteMarks[id]?.note ?? "") : note,
					};
					if (sender.pending("standouts", id)) return;
					if (date === null && warning !== undefined) {
						shelved.set(id, { note: note, warning: warning });
						warnings.delete(id);
						if (warnings.size === 0) withdraw(`Not saved: ${UNREACHABLE}`);
						changed();
					}
					if (date !== null && kept !== undefined) {
						shelved.delete(id);
						warnings.set(id, kept.warning);
						changed();
					}
				},
				superseded: () => sender.pending("standouts", id),
				rollBack: () => rollBackMark(id),
			},
			notice,
			"A mark not saved:",
		);
		changed();
	}

	function setNote(id: string, note: string) {
		const current = marks[id];
		if (current === undefined || current.date === null) return;
		if (current.note === note && !warnings.has(id)) return;
		current.note = note;
		shelved.delete(id);
		saving += 1;
		sender
			.send("standouts", id, { id: id, note: note })
			.then((failure) => {
				saving -= 1;
				if (failure === null) {
					const site = siteMarks[id];
					if (site !== undefined) site.note = note;
					if (!warnings.delete(id)) return;
					if (warnings.size === 0) withdraw(`Not saved: ${UNREACHABLE}`);
				} else {
					warnings.set(id, `Not saved: ${failure}`);
					notice(`Not saved: ${failure}`);
				}
				changed();
			})
			.catch((error) => console.error("A note not saved:", error));
	}

	function toggles(entry: Entry) {
		drawn.set(entry.id, entry);
		const group = railToggles(
			[
				{
					icon: "compass",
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
		const local = marks;
		marks = takeSiteState(
			fresh,
			local,
			(id) => sender.pending("standouts", id),
			(mark) => ({ date: mark.date, note: mark.note }),
		);
		siteMarks = copyMarks(fresh);
		for (const id of warnings.keys()) {
			const note = local[id]?.note ?? "";
			marks[id] = { date: marks[id]?.date ?? null, note: note };
		}
		changed();
	}

	return {
		toggles: toggles,
		entryOf: (id) => drawn.get(id),
		marks: () => marks,
		setNote: setNote,
		warning: (id) => warnings.get(id),
		holdsUnsaved: () => saving > 0 || warnings.size > 0,
		replace: replace,
		onChange: (listener) => {
			listeners.push(listener);
		},
	};
}
