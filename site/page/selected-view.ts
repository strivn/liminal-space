import { hasText } from "../../shared/entry-checks.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import { OWNER_TEXT_CHARS } from "../../shared/owner-protocol.ts";
import { jakartaToday, SHORT_MONTHS } from "./days.ts";
import { el, status } from "./dom.ts";
import { titleLinksOf } from "./entry.ts";
import { needsSignIn, reloadButton } from "./owner.ts";
import { SELECTED_TEXT, VIEW_NAMES } from "./selected.ts";
import type { StandoutBoard } from "./standout-board.ts";
import type { Entry } from "./types.ts";
import { linkAddresses, typeset } from "./typeset.ts";

export type MarkedPaper = { entry: Entry; date: string; note: string };

type TopicLabel = { label: string; count: number };

function topicOf(entry: Entry): string {
	const openalex = entry.openalex;
	if (isJsonObject(openalex) && Array.isArray(openalex.topics)) {
		const main: unknown = openalex.topics[0];
		if (isJsonObject(main) && hasText(main.name)) return main.name;
	}
	return SELECTED_TEXT.noTopic;
}

function topicLabels(papers: MarkedPaper[]): TopicLabel[] {
	const counts = new Map<string, number>();
	for (const paper of papers) {
		const topic = topicOf(paper.entry);
		counts.set(topic, (counts.get(topic) ?? 0) + 1);
	}
	const labels = [...counts].map(([label, count]) => ({
		label: label,
		count: count,
	}));
	return labels.sort(
		(a, b) =>
			Number(a.label === SELECTED_TEXT.noTopic) -
				Number(b.label === SELECTED_TEXT.noTopic) ||
			b.count - a.count ||
			a.label.localeCompare(b.label),
	);
}

function newestMarkFirst(papers: MarkedPaper[]): MarkedPaper[] {
	return papers.slice().sort((a, b) => b.date.localeCompare(a.date));
}

function shortDay(date: string, today: string): string {
	const month = SHORT_MONTHS[Number(date.slice(5, 7)) - 1] ?? "";
	const day = `${Number(date.slice(8))} ${month}`;
	const year = date.slice(0, 4);
	if (year === today.slice(0, 4)) return day;
	return `${day} ${year}`;
}

function authorsLine(authors: string[]): string {
	if (authors.length <= 3) return authors.join(", ");
	return `${authors.slice(0, 2).join(", ")} and ${authors.length - 2} others`;
}

function metaOf(entry: Entry): string {
	const parts: string[] = [];
	if (entry.authors !== undefined && entry.authors.length > 0)
		parts.push(authorsLine(entry.authors));
	if (hasText(entry.venue)) parts.push(entry.venue);
	else if (hasText(entry.source)) parts.push(entry.source);
	return parts.join(" · ");
}

// The owner's copy only
type Notes = Pick<StandoutBoard, "setNote" | "warning">;

type Typing = { drafts: Map<string, string>; redrawing: boolean };

function noteCard(
	paper: MarkedPaper,
	position: number,
	notes: Notes | null,
	typing: Typing,
) {
	const drafts = typing.drafts;
	if (notes === null) {
		if (paper.note.trim() === "") return null;
		return el(
			"div",
			{ class: "note" },
			el("p", { class: "kicker" }, SELECTED_TEXT.note),
			el("p", { class: "standout__text" }, paper.note),
		);
	}
	const box = el("textarea", {
		class: "standout__note",
		id: `note-${position}`,
		"data-entry": paper.entry.id,
		rows: "2",
		maxlength: String(OWNER_TEXT_CHARS),
		placeholder: SELECTED_TEXT.addNote,
		"aria-describedby": `note-hint-${position}`,
	});
	box.value = drafts.get(paper.entry.id) ?? paper.note;
	box.addEventListener("input", () => {
		if (box.value === paper.note) drafts.delete(paper.entry.id);
		else drafts.set(paper.entry.id, box.value);
	});
	const save = () => {
		drafts.delete(paper.entry.id);
		paper.note = box.value;
		notes.setNote(paper.entry.id, box.value);
	};
	// A redraw isn't leaving
	box.addEventListener("change", () => {
		if (!typing.redrawing) save();
	});
	// Redrawn boxes send no change
	box.addEventListener("blur", () => {
		if (!typing.redrawing && drafts.has(paper.entry.id)) save();
	});
	const card = el(
		"div",
		{ class: "note" },
		el(
			"label",
			{ class: "kicker", for: `note-${position}` },
			SELECTED_TEXT.note,
		),
		el(
			"p",
			{ class: "note__hint", id: `note-hint-${position}` },
			SELECTED_TEXT.noteHint,
		),
		box,
	);
	const warning = notes.warning(paper.entry.id);
	if (warning !== undefined) {
		const shownWarning = status("warning", warning);
		shownWarning.classList.add("note__warning");
		const retry = el(
			"button",
			{ type: "button", class: "comment-action" },
			"Retry",
		);
		retry.addEventListener("click", save);
		const actions = el("div", { class: "comment__actions" }, retry);
		if (needsSignIn(warning)) actions.append(reloadButton());
		card.append(shownWarning, actions);
	}
	return card;
}

function paperRow(
	paper: MarkedPaper,
	position: number,
	today: string,
	notes: Notes | null,
	typing: Typing,
) {
	const entry = paper.entry;
	const url = titleLinksOf(entry).title;
	let titleContent: string | HTMLElement = entry.title;
	if (url !== null) titleContent = el("a", { href: url }, entry.title);
	const title = el("h3", { class: "standout__title" }, titleContent);
	const text = [entry.abstract, entry.description].find(hasText);
	let abstract: HTMLElement | null = null;
	if (text !== undefined)
		abstract = el("p", { class: "standout__abstract" }, text);
	if (entry.type === "paper") {
		typeset(title);
		if (abstract !== null) typeset(abstract);
	}
	if (abstract !== null) linkAddresses(abstract);
	return el(
		"article",
		{ class: "standout" },
		el("p", { class: "standout__date" }, shortDay(paper.date, today)),
		el(
			"div",
			null,
			title,
			el("p", { class: "standout__meta" }, metaOf(entry)),
			abstract,
			noteCard(paper, position, notes, typing),
		),
	);
}

export function markKicker(article: HTMLElement): void {
	const link = el("a", { href: "#selected" }, VIEW_NAMES.selected);
	const kicker = article.querySelector(".entry__kicker");
	if (kicker === null)
		article.prepend(el("p", { class: "entry__kicker" }, link));
	else kicker.append(" · ", link);
}

type SelectedView = {
	// A retry means loading failed
	draw: (papers: MarkedPaper[], retry: (() => void) | null) => void;
	wait: () => void;
	holdsTyped: () => boolean;
};

export function createSelectedView(
	root: HTMLElement,
	notesNow: () => Notes | null,
): SelectedView {
	let picked: string | null = null;
	let shown: MarkedPaper[] = [];
	const typing: Typing = { drafts: new Map(), redrawing: false };
	let refocusRetry = false;

	function failure(retry: () => void): HTMLElement[] {
		const button = el(
			"button",
			{ type: "button", class: "comment-action" },
			SELECTED_TEXT.retry,
		);
		button.addEventListener("click", () => {
			refocusRetry = document.activeElement === button;
			retry();
		});
		return [
			status("danger", SELECTED_TEXT.failed),
			el("div", { class: "comment__actions" }, button),
		];
	}

	function wait() {
		root.replaceChildren(
			el("h2", null, VIEW_NAMES.selected),
			el("p", { class: "empty loading" }, SELECTED_TEXT.loading),
		);
	}

	function draw(papers: MarkedPaper[], retry: (() => void) | null) {
		const active = document.activeElement;
		const focused =
			active instanceof HTMLTextAreaElement &&
			root.contains(active) &&
			active.classList.contains("standout__note") &&
			active.dataset.entry !== undefined
				? {
						id: active.dataset.entry,
						start: active.selectionStart,
						end: active.selectionEnd,
					}
				: null;
		shown = newestMarkFirst(papers);
		const labels = topicLabels(shown);
		if (!labels.some((one) => one.label === picked)) picked = null;
		const buttons = labels.map((one, position) => {
			const button = el(
				"button",
				{
					type: "button",
					class: "label",
					"aria-pressed": String(one.label === picked),
				},
				one.label,
				el("span", { class: "label__n" }, String(one.count)),
			);
			button.addEventListener("click", () => {
				picked = one.label === picked ? null : one.label;
				draw(shown, retry);
				// The redraw replaced the button
				root.querySelectorAll<HTMLElement>(".labels button")[position]?.focus();
			});
			return button;
		});
		const today = jakartaToday(new Date());
		const notes = notesNow();
		const rows = shown
			.filter((paper) => picked === null || topicOf(paper.entry) === picked)
			.map((paper, position) =>
				paperRow(paper, position, today, notes, typing),
			);
		let list: HTMLElement[] = [el("div", { class: "standouts" }, ...rows)];
		if (shown.length === 0 && retry === null)
			list = [el("p", { class: "empty" }, SELECTED_TEXT.none)];
		const filter: HTMLElement[] = [];
		if (buttons.length > 0)
			filter.push(
				el(
					"div",
					{ class: "filter" },
					el(
						"p",
						{ class: "filter__heading", id: "topic-filter" },
						SELECTED_TEXT.filterByTopic,
					),
					el(
						"div",
						{
							class: "labels",
							role: "group",
							"aria-labelledby": "topic-filter",
						},
						...buttons,
					),
				),
			);
		const failing = retry === null ? [] : failure(retry);
		typing.redrawing = true;
		root.replaceChildren(
			el("h2", null, VIEW_NAMES.selected),
			...failing,
			...filter,
			...list,
		);
		typing.redrawing = false;
		if (refocusRetry) failing[1]?.querySelector("button")?.focus();
		refocusRetry = false;
		if (focused !== null) {
			const restored = [
				...root.querySelectorAll<HTMLTextAreaElement>(".standout__note"),
			].find((box) => box.dataset.entry === focused.id);
			if (restored !== undefined) {
				restored.focus({ preventScroll: true });
				restored.setSelectionRange(focused.start, focused.end);
			}
		}
	}

	return { draw: draw, wait: wait, holdsTyped: () => typing.drafts.size > 0 };
}
