import { entryGroup } from "../../shared/entry-groups.ts";

export type FeedView = "papers" | "news";
export type View = FeedView | "selected" | "logs";
export const VIEW_NAMES: Record<View, string> = {
	selected: "Selected",
	papers: "Papers",
	news: "News",
	logs: "Logs",
};

export const VIEW_KEYS: Record<View, string> = {
	selected: "S",
	papers: "P",
	news: "N",
	logs: "L",
};

export const SELECTED_TEXT = {
	mark: "Select",
	noTopic: "No topic yet",
	loading: "Loading the selected papers…",
	none: "No papers selected yet",
	failed: "Couldn't load the selected papers",
	retry: "Try again",
	filterByTopic: "Filter by topic",
	note: "Note",
	addNote: "Add a note",
	noteHint: "Shown on the public Selected page. Saves when you leave the box.",
};

export function isFeedView(view: View): view is FeedView {
	return view === "papers" || view === "news";
}

// Papers: papers, reports not from labs
export function feedViewOf(entry: { id: string; type: string }): FeedView {
	if (entry.type === "paper") return "papers";
	const url = entry.id.startsWith("url:") ? entry.id.slice(4) : "";
	if (entryGroup({ type: entry.type, url: url }) === "From the labs") {
		return "news";
	}
	return entry.type === "report" ? "papers" : "news";
}

// A hash other than a view's names an entry
export function isEntryAddress(hash: string): boolean {
	const name = hash.slice(1);
	if (name === "") return false;
	return name !== "feed" && !Object.hasOwn(VIEW_NAMES, name);
}

export function openingView(hash: string, owner: boolean): View {
	if (hash === "#selected") return "selected";
	if (hash === "#logs") return owner ? "logs" : "selected";
	if (hash === "#news") return "news";
	if (hash !== "") return "papers";
	if (owner) return "papers";
	return "selected";
}
