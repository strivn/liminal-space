import { el } from "./dom.ts";
import { feedViewOf } from "./selected.ts";

// Links the day's first news
export function dayNewsLine(
	entries: { id: string; type: string }[],
): HTMLAnchorElement | null {
	const news = entries.filter((entry) => feedViewOf(entry) === "news");
	const first = news[0];
	if (first === undefined) return null;
	const items = news.length === 1 ? "news item" : "news items";
	return el(
		"a",
		{ class: "day-news", href: `#${first.id}` },
		el("span", null, `${news.length} ${items} this day`),
		" ",
		el("span", { class: "day-news__open" }, "Open News"),
	);
}
