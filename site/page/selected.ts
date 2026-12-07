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

// Papers hold papers and reports, News the rest
export function feedViewOf(type: string): FeedView {
	return type === "paper" || type === "report" ? "papers" : "news";
}

export function openingView(hash: string, owner: boolean): View {
	if (hash === "#selected") return "selected";
	if (hash === "#logs") return owner ? "logs" : "selected";
	if (hash === "#news") return "news";
	if (hash !== "") return "papers";
	if (owner) return "papers";
	return "selected";
}
