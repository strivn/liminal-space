import type {
	PageTakeaway,
	Takeaway,
	TakeawayChange,
	TakeawaySource,
} from "../../shared/owner-protocol.ts";
import { commentTime } from "./comments.ts";
import { el, status, withdraw } from "./dom.ts";
import { railButton, showRailIcon, withIcon } from "./icons.ts";
import {
	needsSignIn,
	reloadButton,
	type Sender,
	UNREACHABLE,
} from "./owner.ts";
import { PHONE_QUERY } from "./phone.ts";
import { createPanel } from "./sheet.ts";
import { newestFirst } from "./state.ts";
import type { AllTakeaways, Entry } from "./types.ts";

export type TakeawayBoard = {
	button: (entry: Entry) => HTMLElement;
	replace: (fresh: AllTakeaways) => void;
	holdsUnsaved: () => boolean;
	sheet: HTMLDialogElement;
	sheetHandle: HTMLElement;
	dismissSheet: () => void;
};

type Draft = { id: string | null; text: string; question: string };

const SOURCE_NAMES: Record<TakeawaySource, string> = {
	"claude.ai": "claude.ai",
	ChatGPT: "ChatGPT",
	page: "on the page",
};

const TEXT_ID = "takeaway-text";
const QUESTION_ID = "takeaway-question";

function newId() {
	return crypto.randomUUID();
}

export function createTakeawayBoard(
	saved: AllTakeaways,
	sender: Sender,
	notice: (text: string) => void,
): TakeawayBoard {
	const phoneQuery = window.matchMedia(PHONE_QUERY);
	let memory: AllTakeaways = saved;
	const warnings = new Map<string, string>();
	let sending = 0; // unanswered takeaway saves
	const drafts = new Map<string, Draft>();
	const counts: (() => void)[] = [];
	let shown: Entry | null = null;

	const panel = createPanel({
		titleId: "takeaway-panel-title",
		title: "Takeaways",
		extraClass: "takeaway-panel",
		onClose: () => {
			shown = null;
		},
	});
	const body = panel.body;
	document.body.append(panel.dialog);

	function takeawaysOn(entryId: string): Takeaway[] {
		return memory[entryId] || [];
	}

	function redrawCounts() {
		for (const showCount of counts) showCount();
	}

	function open(entry: Entry) {
		shown = entry;
		if (takeawaysOn(entry.id).length === 0 && !drafts.has(entry.id))
			drafts.set(entry.id, { id: null, text: "", question: "" });
		panel.open(phoneQuery.matches);
		draw();
	}

	function draw() {
		const entry = shown;
		if (entry === null) return;
		const active = document.activeElement;
		const focusedBox =
			active instanceof HTMLTextAreaElement && body.contains(active);
		let focusId: string | null = null;
		if (focusedBox) focusId = active.id;
		const add = el(
			"button",
			{ type: "button", class: "takeaway-add" },
			"Add takeaway",
		);
		add.addEventListener("click", () => {
			const current = drafts.get(entry.id);
			if (current === undefined || current.id !== null)
				drafts.set(entry.id, { id: null, text: "", question: "" });
			draw();
			focusBox(TEXT_ID);
		});
		const nodes: HTMLElement[] = [add];
		const draft = drafts.get(entry.id);
		if (draft !== undefined && draft.id === null)
			nodes.push(editor(entry, draft));
		for (const takeaway of takeawaysOn(entry.id))
			nodes.push(card(entry, takeaway));
		body.replaceChildren(...nodes);
		if (focusId !== null) focusBox(focusId);
		else if (draft !== undefined && draft.id === null && draft.text === "")
			focusBox(TEXT_ID);
	}

	function focusBox(id: string) {
		const box = body.querySelector(`textarea#${id}`);
		if (box instanceof HTMLTextAreaElement) box.focus();
	}

	function editor(entry: Entry, draft: Draft) {
		const text = el("textarea", { id: TEXT_ID, rows: "3" });
		text.value = draft.text;
		const question = el("textarea", { id: QUESTION_ID, rows: "2" });
		question.value = draft.question;
		const save = withIcon(
			el("button", { type: "submit", class: "comment-editor__save" }),
			"Save",
		);
		const cancel = withIcon(
			el("button", { type: "button", class: "comment-editor__cancel" }),
			"Cancel",
		);
		const form = el(
			"form",
			{ class: "comment-editor takeaway-editor" },
			el("label", { for: TEXT_ID }, "Takeaway"),
			text,
			el("label", { for: QUESTION_ID }, "Question (optional)"),
			question,
			el("div", { class: "comment-editor__buttons" }, save, cancel),
		);
		const updateSave = () => {
			save.disabled = text.value.trim() === "";
		};
		text.addEventListener("input", () => {
			draft.text = text.value;
			updateSave();
		});
		question.addEventListener("input", () => {
			draft.question = question.value;
		});
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			if (text.value.trim() === "") return;
			saveDraft(entry, draft);
		});
		cancel.addEventListener("click", () => {
			drafts.delete(entry.id);
			draw();
		});
		updateSave();
		return form;
	}

	function card(entry: Entry, takeaway: Takeaway) {
		const node = el("section", {
			class: "takeaway-card",
			"data-takeaway": takeaway.id,
		});
		const draft = drafts.get(entry.id);
		if (draft !== undefined && draft.id === takeaway.id) {
			node.append(editor(entry, draft));
			return node;
		}
		node.append(el("p", { class: "takeaway-card__text" }, takeaway.text));
		if (takeaway.question !== null)
			node.append(
				el(
					"p",
					{ class: "takeaway-card__question" },
					`Q: ${takeaway.question}`,
				),
			);
		let meta = `${commentTime(takeaway.created, new Date())} · ${SOURCE_NAMES[takeaway.source]}`;
		if (takeaway.edited !== null) meta += " · edited";
		node.append(el("p", { class: "takeaway-card__meta" }, meta));
		const warning = warnings.get(takeaway.id);
		if (warning !== undefined) {
			const shownWarning = status("warning", warning);
			shownWarning.classList.add("takeaway-card__warning");
			node.append(shownWarning);
		}
		const actions = el("div", { class: "comment__actions" });
		if (warning?.startsWith("Not saved")) {
			const retry = el(
				"button",
				{ type: "button", class: "comment-action" },
				"Retry",
			);
			retry.addEventListener("click", () => {
				save(entry, takeaway);
				draw();
			});
			actions.append(retry);
		}
		if (warning !== undefined && needsSignIn(warning))
			actions.append(reloadButton());
		const edit = withIcon(
			el("button", { type: "button", class: "comment-action" }),
			"Edit",
		);
		edit.addEventListener("click", () => {
			drafts.set(entry.id, {
				id: takeaway.id,
				text: takeaway.text,
				question: takeaway.question || "",
			});
			draw();
			focusBox(TEXT_ID);
		});
		const remove = withIcon(
			el("button", { type: "button", class: "comment-action" }),
			"Delete",
		);
		remove.addEventListener("click", () => deleteTakeaway(entry, takeaway));
		actions.append(edit, remove);
		node.append(actions);
		return node;
	}

	function saveDraft(entry: Entry, draft: Draft) {
		const now = new Date().toISOString();
		const question = draft.question.trim();
		let kept: string | null = null;
		if (question !== "") kept = question;
		let takeaway: Takeaway = {
			id: newId(),
			text: draft.text.trim(),
			question: kept,
			created: now,
			edited: null,
			source: "page",
		};
		const others: Takeaway[] = [];
		for (const old of takeawaysOn(entry.id)) {
			if (old.id === draft.id) {
				takeaway = {
					id: old.id,
					text: draft.text.trim(),
					question: kept,
					created: old.created,
					edited: now,
					source: old.source,
				};
			} else {
				others.push(old);
			}
		}
		memory[entry.id] = newestFirst(others.concat([takeaway]));
		drafts.delete(entry.id);
		save(entry, takeaway);
		redrawCounts();
		draw();
	}

	function save(entry: Entry, takeaway: Takeaway) {
		const resent = warnings.delete(takeaway.id);
		const sent: PageTakeaway = {
			id: takeaway.id,
			text: takeaway.text,
			question: takeaway.question,
			created: takeaway.created,
			edited: takeaway.edited,
		};
		const change = { entryId: entry.id, save: sent };
		send(entry, change, takeaway.id, "Not saved", undefined, resent);
	}

	function halfWritten([entryId, draft]: [string, Draft]) {
		if (draft.id === null)
			return draft.text.trim() !== "" || draft.question.trim() !== "";
		// Deleted takeaways show no box
		const stored = takeawaysOn(entryId).find((each) => each.id === draft.id);
		if (stored === undefined) return false;
		return (
			draft.text !== stored.text || draft.question !== (stored.question || "")
		);
	}

	function anyUnsaved() {
		return [...warnings.values()].some((text) => text.startsWith("Not saved"));
	}

	function holdsUnsaved() {
		return sending > 0 || anyUnsaved() || [...drafts].some(halfWritten);
	}

	function deleteTakeaway(entry: Entry, takeaway: Takeaway) {
		if (!window.confirm("Delete this takeaway?")) return;
		const before = takeawaysOn(entry.id);
		const left = before.filter((each) => each.id !== takeaway.id);
		if (left.length === 0) delete memory[entry.id];
		else memory[entry.id] = left;
		warnings.delete(takeaway.id);
		send(
			entry,
			{ entryId: entry.id, delete: takeaway.id },
			takeaway.id,
			"Not deleted",
			() => {
				memory[entry.id] = newestFirst(
					takeawaysOn(entry.id).concat([takeaway]),
				);
			},
		);
		redrawCounts();
		draw();
	}

	function send(
		entry: Entry,
		change: TakeawayChange,
		takeawayId: string,
		what: string,
		undo?: () => void,
		resent = false,
	) {
		const saving = what === "Not saved";
		if (saving) sending += 1;
		sender
			.send("takeaways", entry.id, change)
			.then((failure) => {
				if (saving) sending -= 1;
				if (failure === null) {
					// A later save landed
					const landed = warnings.delete(takeawayId);
					if (landed && shown?.id === entry.id) draw();
					if ((resent || landed) && !anyUnsaved())
						withdraw(`Not saved: ${UNREACHABLE}`);
					return;
				}
				if (undo !== undefined) undo();
				warnings.set(takeawayId, `${what}: ${failure}`);
				redrawCounts();
				if (shown !== null && shown.id === entry.id) draw();
				if (saving) notice(`${what}: ${failure}`);
			})
			.catch((error) => console.error("A takeaway not drawn:", error));
	}

	function button(entry: Entry) {
		const takeaway = railButton("takeaway", "takeaway", "Takeaway");
		const showCount = () => {
			const count = takeawaysOn(entry.id).length;
			let name = "Takeaway";
			if (count > 0) name = `Takeaway (${count})`;
			showRailIcon(takeaway, "takeaway", name);
			takeaway.classList.toggle("rail-button--filled", count > 0);
			if (count > 0)
				takeaway.append(
					el(
						"span",
						{ class: "takeaway-count", "aria-hidden": "true" },
						String(count),
					),
				);
		};
		counts.push(showCount);
		showCount();
		takeaway.addEventListener("click", () => open(entry));
		return takeaway;
	}

	function replace(fresh: AllTakeaways) {
		const next: AllTakeaways = Object.create(null);
		for (const entryId of Object.keys(fresh)) {
			// Local copy wins while sending
			if (sender.pending("takeaways", entryId)) continue;
			const list = fresh[entryId];
			if (list !== undefined) next[entryId] = list;
		}
		for (const entryId of Object.keys(memory)) {
			if (sender.pending("takeaways", entryId)) {
				const local = memory[entryId];
				if (local !== undefined) next[entryId] = local;
				continue;
			}
			const unsaved = takeawaysOn(entryId).filter((takeaway) =>
				warnings.has(takeaway.id),
			);
			if (unsaved.length === 0) continue;
			const ids = unsaved.map((takeaway) => takeaway.id);
			const others = (next[entryId] || []).filter(
				(takeaway) => !ids.includes(takeaway.id),
			);
			next[entryId] = newestFirst(others.concat(unsaved));
		}
		memory = next;
		redrawCounts();
		draw();
	}

	return {
		button: button,
		replace: replace,
		holdsUnsaved: holdsUnsaved,
		sheet: panel.dialog,
		sheetHandle: panel.handle,
		dismissSheet: () => panel.dialog.close(),
	};
}
