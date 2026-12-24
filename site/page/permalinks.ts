import { hashIds, hashTarget, openPermalink } from "./contents.ts";
import type { MonthLoader } from "./data.ts";
import type { OlderDay } from "./older-day.ts";
import type { PageModel } from "./page-model.ts";

type PermalinkDeps = {
	loadMonth: MonthLoader;
	isShown: (id: string) => boolean;
	showDay: (date: string) => void;
	fillMonth: (month: string, monthLines: unknown[], asked?: OlderDay) => void;
	showDayError: (pair: OlderDay) => void;
	openComments: (entryId: string) => void;
};

// Set by reply notifications
const COMMENTS_PARAM = "comments";
const COMMENTS_OPEN = "open";

function openRequestedComments(deps: PermalinkDeps) {
	const params = new URLSearchParams(location.search);
	if (params.get(COMMENTS_PARAM) !== COMMENTS_OPEN) return;
	const target = hashTarget();
	if (target === null) return;
	params.delete(COMMENTS_PARAM);
	let query = params.toString();
	if (query !== "") query = `?${query}`;
	history.replaceState(null, "", location.pathname + query + location.hash);
	deps.openComments(target.id);
}

export function createPermalinks(model: PageModel, deps: PermalinkDeps) {
	function followPermalink() {
		const target = hashTarget();
		if (target) {
			const date = target.closest<HTMLElement>("[data-date]")?.dataset.date;
			if (date !== undefined && !deps.isShown(target.id)) deps.showDay(date);
			openPermalink();
			openRequestedComments(deps);
			return;
		}
		const ids = hashIds();
		const pair = model.olderPairs.find(
			(older) => older.ids !== null && older.ids.some((id) => ids.includes(id)),
		);
		if (pair === undefined) return;
		const id = pair.ids?.find((own) => ids.includes(own));
		if (id !== undefined && !deps.isShown(id)) deps.showDay(pair.day.date);
		deps
			.loadMonth(pair.month)
			.then(
				(monthLines) => {
					deps.fillMonth(pair.month, monthLines, pair);
					openPermalink();
					openRequestedComments(deps);
				},
				() => {
					pair.details.open = true;
				},
			)
			.catch((error) => {
				console.error("%s not followed:", location.hash, error);
				deps.showDayError(pair);
				pair.details.open = true;
			});
	}

	function start() {
		followPermalink();
		window.addEventListener("hashchange", followPermalink);
	}

	// As the reply's address would
	function openThread(entryId: string) {
		const params = new URLSearchParams(location.search);
		params.set(COMMENTS_PARAM, COMMENTS_OPEN);
		history.replaceState(null, "", `${location.pathname}?${params}`);
		// Without the hash, this changes it
		location.replace(`#${encodeURIComponent(entryId)}`);
	}

	// A missing paper loads once
	function loadThread(entryId: string) {
		const params = new URLSearchParams(location.search);
		if (
			params.get(COMMENTS_PARAM) === COMMENTS_OPEN &&
			hashIds().includes(entryId)
		)
			return;
		location.assign(
			`?${COMMENTS_PARAM}=${COMMENTS_OPEN}#${encodeURIComponent(entryId)}`,
		);
	}

	return {
		followPermalink: followPermalink,
		start: start,
		openThread: openThread,
		loadThread: loadThread,
	};
}
