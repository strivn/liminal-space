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
	filterByTopic: "Filter by topic",
	note: "Note",
	addNote: "Add a note",
	noteHint: "Shown on the public Selected page.",
};

export function isFeedView(view: View): view is FeedView {
	return view === "papers" || view === "news";
}

// Papers: papers and reports
export function feedViewOf(type: string): FeedView {
	return type === "paper" || type === "report" ? "papers" : "news";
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
