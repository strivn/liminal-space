import { paperProgress } from "./days.ts";
import { el } from "./dom.ts";
import type { Entry, ReadState } from "./types.ts";

export function progressShare(
	entries: Entry[],
	state: ReadState,
): number | null {
	const progress = paperProgress(entries, state);
	if (progress.total === 0) return null;
	return progress.read / progress.total;
}

export function drawProgress(
	container: HTMLElement,
	entries: Entry[],
	state: ReadState,
): void {
	const share = progressShare(entries, state);
	if (share === null) {
		container.replaceChildren();
		return;
	}
	const progress = paperProgress(entries, state);
	const fill = el("i");
	fill.style.width = `${share * 100}%`;
	const bar = el(
		"div",
		{
			class: "progress__bar",
			role: "progressbar",
			"aria-label": "Papers read",
			"aria-valuemin": "0",
			"aria-valuemax": String(progress.total),
			"aria-valuenow": String(progress.read),
			"aria-valuetext": progress.text,
		},
		fill,
	);
	container.replaceChildren(
		bar,
		el("p", { class: "progress__text" }, progress.text),
	);
}

export function drawBarProgress(
	line: HTMLElement,
	entries: Entry[],
	state: ReadState,
): void {
	const share = progressShare(entries, state);
	if (share === null) {
		line.replaceChildren();
		return;
	}
	const fill = el("i");
	fill.style.width = `${share * 100}%`;
	line.replaceChildren(fill);
}
