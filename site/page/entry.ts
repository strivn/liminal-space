// Draws entries and the heatmap
import { hasText } from "../../shared/entry-checks.ts";
import { isLabFigure } from "../../shared/lab-figures.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import type { Depth } from "../../shared/owner-protocol.ts";
import { isRelayPdfUrl } from "../../shared/pdf-relay.ts";
import SOURCE_ICONS from "../icons/index.json" with { type: "json" };
import PREPRINT_ICONS from "../icons/preprint-servers.json" with {
	type: "json",
};
import type { CommentBoard, CommentView } from "./comment-board.ts";
import { isOwnerPage, siteFile } from "./data.ts";
import {
	dayCrowned,
	heatCaption,
	heatLevel,
	heatmapDays,
	heatTitle,
	LONG_DATE,
	shortDayLabel,
	weekCrowned,
} from "./days.ts";
import { announce, el } from "./dom.ts";
import type { FeedbackBoard } from "./feedback-board.ts";
import {
	conferenceIcon,
	crownIcon,
	type RailIcon,
	railButton,
	railToggles,
	showRailIcon,
} from "./icons.ts";
import { openAlexLines } from "./openalex-lines.ts";
import { OWNER_API } from "./owner.ts";
import type { StandoutBoard } from "./standout-board.ts";
import { readCounts } from "./state.ts";
import type { TagBoard } from "./tag-board.ts";
import type { TakeawayBoard } from "./takeaway-board.ts";
import {
	discussLink,
	httpsUrl,
	metaLine,
	publishedLine,
	publishedPageOf,
	referenceText,
	safeUrl,
	talkLink,
} from "./text.ts";
import type { Entry, ReadState } from "./types.ts";
import { linkAddresses, typeset } from "./typeset.ts";

function readToggles(
	entry: Entry,
	state: ReadState,
	onChange: (entry: Entry, depth: Depth) => void,
	views: (() => void)[],
) {
	if (entry.type !== "paper") return null;
	const choices: { depth: Depth; text: string; icon: RailIcon }[] = [
		{ depth: "abstract", text: "Abstract", icon: "abstract" },
		{ depth: "paper", text: "Paper", icon: "paper" },
	];
	const toggles = choices.map((choice) => ({
		icon: choice.icon,
		name: choice.text,
		// Pressed when saved depth matches
		pressed: () => {
			const saved = state[entry.id];
			return Boolean(saved && saved.depth === choice.depth);
		},
		press: () => onChange(entry, choice.depth),
	}));
	const group = railToggles(toggles, views);
	// The phone swipe presses these
	group.querySelectorAll("button").forEach((button, index) => {
		const choice = choices[index];
		if (choice !== undefined) button.dataset.depth = choice.depth;
	});
	return group;
}

function venueSourceLink(url: unknown) {
	const safe = safeUrl(url);
	if (!safe) return null;
	let host: string;
	try {
		host = new URL(safe).hostname.replace(/^www\./, "");
	} catch {
		return null; // Bare http:// isn't an address
	}
	let text = host;
	if (host === "arxiv.org" || host === "export.arxiv.org")
		text = "the paper's first page";
	return el("a", { href: safe }, text);
}

function acceptedLine(entry: Entry) {
	if (!hasText(entry.venue)) return null;
	const line = el(
		"p",
		{ class: "entry__venue entry__venue--accepted" },
		`Accepted at ${entry.venue}`,
	);
	const source = venueSourceLink(entry.venue_source);
	if (source) line.append(" · ", source);
	return line;
}

// Only arXiv's HTML figures load
const FIGURE_SITE = "https://arxiv.org/html/";
const COPIED_MS = 2000;

function isSize(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function figureNode(entry: Entry) {
	const figure = entry.figure;
	if (!isJsonObject(figure) || typeof figure.src !== "string") return null;
	const isPaper = entry.type === "paper";
	if (isPaper && !figure.src.startsWith(FIGURE_SITE)) return null;
	if (
		!isPaper &&
		(typeof entry.url !== "string" || !isLabFigure(entry.url, figure.src))
	)
		return null;

	// Set loading before src
	const attributes: Record<string, string> = {
		loading: "lazy",
		decoding: "async",
	};
	if (!isPaper) attributes.referrerpolicy = "no-referrer";
	attributes.src = figure.src;
	attributes.alt = "Figure 1";
	if (!isPaper) attributes.alt = hasText(figure.alt) ? figure.alt : "Figure";
	const image = el("img", attributes);
	// Reserve the image's box
	if (isSize(figure.width) && isSize(figure.height)) {
		image.setAttribute("width", String(figure.width));
		image.setAttribute("height", String(figure.height));
	}
	// The image is the link
	let shown: HTMLElement = image;
	const from = safeUrl(figure.from);
	if (from)
		shown = el(
			"a",
			{
				class: "entry__figure-link",
				href: from,
				title: isPaper ? "Figure 1 in arXiv's HTML version" : "Open the post",
			},
			image,
		);
	const node = el("figure", { class: "entry__figure" }, shown);
	if (hasText(figure.caption)) {
		const caption = el("figcaption", null, figure.caption);
		if (isPaper) typeset(caption);
		linkAddresses(caption);
		node.append(caption);
	}
	// Skip figures that can't load
	image.addEventListener("error", () => node.remove());
	return node;
}

function pdfLinkOf(entry: Entry) {
	for (const link of entry.links || []) {
		if (!isJsonObject(link)) continue;
		const url = safeUrl(link.url);
		if (link.label === "PDF" && url) return url;
	}
	return null;
}

function preprintOf(entry: Entry) {
	const stored = isJsonObject(entry.preprint) ? entry.preprint : null;
	const page = httpsUrl(stored?.url);
	if (page !== null) {
		return {
			server: String(stored?.server ?? ""),
			page: page,
			pdf: httpsUrl(stored?.pdf),
		};
	}
	const url = safeUrl(entry.url);
	if (!url?.startsWith("https://arxiv.org/")) return null;
	return { server: "arXiv", page: url, pdf: pdfLinkOf(entry) };
}

export function titleLinksOf(entry: Entry) {
	const url = safeUrl(entry.url);
	if (entry.type !== "paper")
		return {
			title: url,
			direct: url,
			url: url,
			publishedPage: null,
			preprint: null,
		};
	const publishedPage = publishedPageOf(entry);
	const preprint = preprintOf(entry);
	// Own links name the PDF
	const isPublishedItself =
		publishedPage !== null && !isJsonObject(entry.camera_ready);
	const ownPdf = pdfLinkOf(entry);
	const publishedPdf =
		httpsUrl(entry.camera_ready_pdf) ?? (isPublishedItself ? ownPdf : null);
	const direct =
		publishedPdf ??
		preprint?.pdf ??
		ownPdf ??
		publishedPage ??
		preprint?.page ??
		url;
	let title = direct;
	if (
		isOwnerPage() &&
		typeof entry.id === "string" &&
		isRelayPdfUrl(entry.camera_ready_pdf)
	) {
		title = `${OWNER_API}pdf?id=${encodeURIComponent(entry.id)}`;
	}
	return {
		title: title,
		direct: direct,
		url: url,
		publishedPage: publishedPage,
		preprint: preprint,
	};
}

function sourceIconFile(url: string) {
	let host: string;
	try {
		host = new URL(url).host;
	} catch {
		return null;
	}
	const icons: Record<string, string> = { ...SOURCE_ICONS, ...PREPRINT_ICONS };
	return Object.hasOwn(icons, host) ? icons[host] : null;
}

function sourceIcon(url: string) {
	const file = sourceIconFile(url);
	if (!file) return null;
	return el("img", {
		class: "entry__icon",
		src: siteFile(`icons/${file}`),
		alt: "",
	});
}

function preprintIconLink(server: string, page: string) {
	const file = sourceIconFile(page);
	if (!file) return null;
	const label = `${server} preprint page`;
	return el(
		"a",
		{
			class: "entry__preprint",
			href: page,
			"aria-label": label,
			title: label,
		},
		el("img", {
			class: "entry__preprint-icon",
			src: siteFile(`icons/${file}`),
			alt: "",
		}),
	);
}

// Conference mark opens published page
function conferenceMark(page: string) {
	return el(
		"a",
		{
			class: "entry__conference",
			href: page,
			"aria-label": "Published version",
			title: "Published version",
		},
		conferenceIcon(),
	);
}

// Unaltered per arXiv's guidelines
function arxivLogomark(url: string) {
	const mark = el("img", {
		class: "entry__arxiv-mark",
		src: siteFile("arxiv-logomark-small.svg"),
		alt: "arXiv",
	});
	return el(
		"a",
		{
			class: "entry__arxiv",
			href: url,
			"aria-label": "arXiv abstract page",
			title: "arXiv abstract page",
		},
		mark,
	);
}

export type EntryControls = {
	readState: ReadState;
	onReadChange: (entry: Entry, depth: Depth) => void;
	toggleViews: (() => void)[];
	board: CommentBoard;
	tagBoard: TagBoard;
	feedbackBoard: FeedbackBoard;
	standoutBoard: StandoutBoard;
	takeawayBoard: TakeawayBoard;
};

export type Typesetting = "now" | "on unfold";

const waitingTypeset = new WeakMap<Element, () => void>();

// Typeset math of unfolded days
export function typesetFolded(container: Element): void {
	for (const article of container.querySelectorAll("article.entry")) {
		const finish = waitingTypeset.get(article);
		if (finish === undefined) continue;
		waitingTypeset.delete(article);
		finish();
	}
}

export function renderEntry(
	entry: Entry,
	controls: EntryControls | null,
	typesetting: Typesetting = "now",
) {
	const isPaper = entry.type === "paper";
	// Skip a duplicate PDF link
	const {
		publishedPage,
		preprint,
		title: titleUrl,
		direct: directUrl,
	} = titleLinksOf(entry);
	// Authors and published date
	let byline: HTMLElement | null = null;
	const authors = (entry.authors || []).join(", ");
	if (authors) byline = el("p", { class: "entry__byline" }, authors);
	let published: HTMLElement | null = null;
	if (entry.published)
		published = el(
			"p",
			{ class: "entry__date" },
			LONG_DATE.format(new Date(`${entry.published}T00:00:00Z`)),
		);
	const links: HTMLElement[] = [];
	for (const link of entry.links || []) {
		if (!isJsonObject(link)) continue;
		const linkUrl = safeUrl(link.url);
		if (!linkUrl) continue;
		if (linkUrl === directUrl && link.label === "PDF") continue;
		// Non-text labels become text
		let label: string | null = null;
		if (link.label !== null && link.label !== undefined)
			label = String(link.label);
		links.push(el("a", { href: linkUrl }, label));
	}

	// Each only with its field
	let surprise = null;
	if (entry.pick === "surprise")
		surprise = el("p", { class: "entry__kicker" }, "Surprise");
	let journalRef = null;
	if (entry.journal_ref) {
		journalRef = el(
			"p",
			{ class: "entry__venue" },
			`Journal reference: ${entry.journal_ref}`,
		);
		linkAddresses(journalRef);
	}
	let comment = null;
	if (entry.comment) {
		comment = el("p", { class: "entry__venue" }, `Comments: ${entry.comment}`);
		linkAddresses(comment);
	}
	let description = null;
	if (!isPaper && entry.description) {
		const descriptionText = el("p", null, String(entry.description));
		linkAddresses(descriptionText);
		description = el("div", { class: "entry__description" }, descriptionText);
	}

	let titleContent: string | HTMLElement = entry.title;
	// A drag can select words
	if (titleUrl)
		titleContent = el("a", { href: titleUrl, draggable: "false" }, entry.title);
	const title = el("h3", { class: "entry__title" }, titleContent);
	// Conference mark before preprint logo
	const publishedHeader = publishedLine(entry);
	if (publishedHeader !== null && publishedPage !== null)
		title.append(conferenceMark(publishedPage));
	// Preprint logo opens its page
	if (preprint !== null && preprint.page !== titleUrl) {
		const host = URL.parse(preprint.page)?.hostname ?? "";
		const logo =
			host === "arxiv.org" || host.endsWith(".arxiv.org")
				? arxivLogomark(preprint.page)
				: preprintIconLink(preprint.server, preprint.page);
		if (logo) title.append(logo);
	}
	// Site icon before the title
	const url = safeUrl(entry.url);
	const icon = !isPaper && url ? sourceIcon(url) : null;
	if (icon) title.prepend(icon);
	let abstract: HTMLElement | null = null;
	if (entry.abstract)
		abstract = el("p", { class: "entry__abstract" }, String(entry.abstract));
	// Only papers carry TeX
	const shownAbstract = abstract;
	function finishText() {
		if (isPaper) {
			typeset(title);
			if (shownAbstract) typeset(shownAbstract);
		}
		if (!titleUrl) linkAddresses(title);
		if (shownAbstract) linkAddresses(shownAbstract);
	}
	if (typesetting === "now") finishText();
	let linksRow: HTMLElement | null = null;
	if (links.length) linksRow = el("p", { class: "entry__links" }, ...links);

	const body = el(
		"div",
		{ class: "entry__body" },
		title,
		byline,
		published,
		publishedHeader === null ? acceptedLine(entry) : null,
		journalRef,
		comment,
		description,
		abstract,
		openAlexLines(entry),
		figureNode(entry),
		linksRow,
	);
	const meta = el(
		"p",
		{ class: "entry__meta" },
		publishedHeader ?? metaLine(entry),
	);
	if (entry.ad_hoc === true)
		meta.append(el("span", { class: "entry__origin" }, "Ad hoc"));
	if (controls === null) {
		const plain = el(
			"article",
			{ class: "entry entry--plain", id: entry.id },
			surprise,
			meta,
			body,
		);
		if (typesetting === "on unfold") waitingTypeset.set(plain, finishText);
		return plain;
	}

	const comments = controls.board.entryView(entry, {
		title: title,
		abstract: abstract,
	});
	const article = el(
		"article",
		{ class: "entry", id: entry.id },
		surprise,
		meta,
		body,
		entryRail(entry, controls, comments),
		comments.column,
	);
	controls.board.attach(comments, article);
	if (typesetting === "on unfold") waitingTypeset.set(article, finishText);
	return article;
}

function entryRail(
	entry: Entry,
	controls: EntryControls,
	comments: CommentView,
) {
	// Copy shows check or cross
	const copy = railButton("copy", "copy", "Copy");
	let copiedTimer = 0;
	copy.addEventListener("click", () => {
		window.clearTimeout(copiedTimer);
		navigator.clipboard.writeText(referenceText(entry)).then(
			() => {
				showRailIcon(copy, "copied", "Copied");
				announce("Copied", "quiet", COPIED_MS);
				window.clearTimeout(copiedTimer);
				copiedTimer = window.setTimeout(() => {
					showRailIcon(copy, "copy", "Copy");
				}, COPIED_MS);
			},
			() => {
				showRailIcon(copy, "copyFailed", "Copy failed");
				announce("Copy failed", "quiet", COPIED_MS);
			},
		);
	});
	// New tab, with noopener
	const discuss = el("a", {
		class: "rail-button discuss",
		href: discussLink(entry),
		target: "_blank",
		rel: "noopener noreferrer",
	});
	showRailIcon(discuss, "discuss", "Discuss");
	const talk = el("a", {
		class: "rail-button discuss",
		href: talkLink(entry),
		target: "_blank",
		rel: "noopener noreferrer",
	});
	showRailIcon(talk, "talk", "Talk about it");
	let railClass = "entry__rail";
	if (entry.type === "paper") railClass += " entry__rail--paper";
	// Phones lay out one row
	return el(
		"div",
		{ class: railClass },
		el(
			"div",
			{ class: "entry__rail-col" },
			el(
				"div",
				{ class: "entry__rail-group" },
				comments.addButton,
				comments.countButton,
				copy,
			),
			readToggles(
				entry,
				controls.readState,
				controls.onReadChange,
				controls.toggleViews,
			),
			controls.feedbackBoard.toggles(entry),
			controls.standoutBoard.toggles(entry),
		),
		el(
			"div",
			{ class: "entry__rail-col" },
			el(
				"div",
				{ class: "entry__rail-group" },
				discuss,
				talk,
				controls.takeawayBoard.button(entry),
			),
			controls.tagBoard.toggles(entry),
		),
	);
}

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

export function stripSquare(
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
	square.append(crownIcon("phone-bar__crown"));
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
			square.append(crownIcon("heatmap__crown"));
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
		crown.append(crownIcon());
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
