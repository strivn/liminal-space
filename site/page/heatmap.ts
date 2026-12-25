import {
	dayCrowned,
	heatCaption,
	heatLevel,
	heatmapDays,
	heatTitle,
	shortDayLabel,
	weekCrowned,
} from "./days.ts";
import { el } from "./dom.ts";
import { iconSvg } from "./icons.ts";
import { readCounts } from "./state.ts";
import type { ReadState } from "./types.ts";

// Escape hides the heatmap caption
export function hideCaptionOnEscape(heatmap: HTMLElement | null): void {
	if (heatmap === null) throw new Error("index.html has no #heatmap");
	document.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		const caption = heatmap.querySelector<HTMLElement>(".heatmap__caption");
		if (caption !== null) caption.hidden = true;
		for (const square of heatmap.querySelectorAll("[aria-describedby]"))
			square.removeAttribute("aria-describedby");
	});
}

function stripSquare(
	date: string,
	entries: { id: string; type: string }[],
	state: ReadState,
	crowned: boolean,
	onOpenDay: (date: string) => Promise<void>,
): HTMLElement {
	const { square, counts } = daySquare(date, entries, state, onOpenDay);
	if (!crowned) {
		square.textContent = String(Number(date.slice(8)));
		return square;
	}
	// The label names the crown
	square.append(iconSvg("crown", "phone-bar__crown"));
	square.setAttribute(
		"aria-label",
		`${heatTitle(date, counts)} · a paper read in depth`,
	);
	return square;
}

function daySquare(
	date: string,
	entries: { id: string; type: string }[],
	state: ReadState,
	onOpenDay: (date: string) => Promise<void>,
) {
	const counts = readCounts(entries, state);
	const square = el(counts.items > 0 ? "button" : "span", {
		class: `heatmap__day heatmap__day--${heatLevel(counts.read, counts.total)}`,
		"aria-label": heatTitle(date, counts),
		"data-date": date,
	});
	// Spans can't carry ARIA names
	if (!(square instanceof HTMLButtonElement))
		square.setAttribute("role", "img");
	if (square instanceof HTMLButtonElement) {
		square.type = "button";
		square.addEventListener("click", () => {
			void onOpenDay(date);
		});
	}
	return { square: square, counts: counts };
}

export function drawHeatStrip(
	strip: HTMLElement | null,
	days: { date: string; entries: { id: string; type: string }[] }[],
	state: ReadState,
	today: string,
	onOpenDay: (date: string) => Promise<void>,
): void {
	if (strip === null) throw new Error("index.html has no #heat-strip");
	const entriesByDate = new Map(days.map((day) => [day.date, day.entries]));
	const squares = heatmapDays(today)
		.slice(-7)
		.map((date) => {
			const entries = entriesByDate.get(date) || [];
			const square = stripSquare(
				date,
				entries,
				state,
				dayCrowned(entries, state),
				onOpenDay,
			);
			if (date === strip.dataset.current)
				square.setAttribute("aria-current", "true");
			return square;
		});
	strip.replaceChildren(...squares);
}

export function drawHeatmap(
	heatmap: HTMLElement | null,
	days: { date: string; entries: { id: string; type: string }[] }[],
	state: ReadState,
	today: string,
	onOpenDay: (date: string) => Promise<void>,
): void {
	if (heatmap === null) throw new Error("index.html has no #heatmap");
	const entriesByDate = new Map(days.map((day) => [day.date, day.entries]));
	const dates = heatmapDays(today);
	const focused = document.activeElement;
	const focusDate =
		focused instanceof HTMLElement && heatmap.contains(focused)
			? focused.dataset.date
			: undefined;
	const tooltip = el("div", {
		id: "heatmap-caption",
		class: "heatmap__caption",
		role: "tooltip",
		hidden: "",
	});
	const squares = dates.map((date, index) => {
		const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
		const firstWeekday =
			(new Date(`${dates[0]}T00:00:00Z`).getUTCDay() + 6) % 7;
		const column = Math.floor((index + firstWeekday) / 7) + 1;
		const drawn = daySquare(
			date,
			entriesByDate.get(date) || [],
			state,
			onOpenDay,
		);
		const square = drawn.square;
		const counts = drawn.counts;
		// Deep read crowns the square
		if (dayCrowned(entriesByDate.get(date) || [], state))
			square.append(iconSvg("crown", "heatmap__crown"));
		square.setAttribute(
			"style",
			`grid-column: ${column}; grid-row: ${((weekday + 6) % 7) + 2}`,
		);
		square.addEventListener("click", () => {
			tooltip.hidden = true;
		});
		const show = () => {
			tooltip.textContent = heatCaption(date, counts);
			tooltip.hidden = false;
			square.setAttribute("aria-describedby", tooltip.id);
		};
		const hide = () => {
			tooltip.hidden = true;
			square.removeAttribute("aria-describedby");
		};
		square.addEventListener("mouseenter", show);
		square.addEventListener("focus", show);
		square.addEventListener("mouseleave", hide);
		square.addEventListener("blur", hide);
		return square;
	});
	// First column may start offscreen
	const mondays = dates
		.filter(
			(date, index) =>
				index === 0 || new Date(`${date}T00:00:00Z`).getUTCDay() === 1,
		)
		.map((date) => {
			const monday = new Date(`${date}T00:00:00Z`);
			monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
			return monday.toISOString().slice(0, 10);
		});
	const weeks = mondays.map((monday, index) =>
		el(
			"span",
			{
				class: "heatmap__week",
				style: `grid-column: ${index + 1}; grid-row: 1`,
			},
			shortDayLabel(monday).slice(4),
		),
	);
	// Crown a fully read week
	const weekCrowns: HTMLElement[] = [];
	mondays.forEach((monday, index) => {
		if (!weekCrowned(monday, entriesByDate, state)) return;
		const crown = el("span", {
			class: "heatmap__week-crown",
			role: "img",
			"aria-label": `A paper read on all 7 days of the week of ${shortDayLabel(monday).slice(4)}`,
			"data-week": monday,
			style: `grid-column: ${index + 1}; grid-row: 9`,
		});
		crown.append(iconSvg("crown"));
		weekCrowns.push(crown);
	});
	const caption = el(
		"div",
		{
			class: "heatmap__feedback",
			style: `grid-column: 1 / span ${weeks.length}`,
		},
		tooltip,
	);
	heatmap.replaceChildren(...weeks, ...squares, ...weekCrowns, caption);
	if (focusDate !== undefined)
		squares
			.find((square) => square.dataset.date === focusDate)
			?.focus({ preventScroll: true });
}
