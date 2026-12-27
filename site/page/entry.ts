// Draws entries

import { isLabFigure } from "../../shared/lab-figures.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import type { Depth } from "../../shared/owner-protocol.ts";
import { isRelayPdfUrl } from "../../shared/pdf-relay.ts";
import { hasText } from "../../shared/text.ts";
import SOURCE_ICONS from "../icons/index.json" with { type: "json" };
import PREPRINT_ICONS from "../icons/preprint-servers.json" with {
	type: "json",
};
import { railButton, railToggles, showRailIcon } from "./buttons.ts";
import type { CommentBoard, CommentView } from "./comment-board.ts";
import { isOwnerPage, siteFile } from "./data.ts";
import { LONG_DATE, utcDay } from "./days.ts";
import { announce, el } from "./dom.ts";
import {
	discussLink,
	metaLine,
	publishedLine,
	publishedPageOf,
	referenceText,
	talkLink,
} from "./entry-text.ts";
import type { FeedbackBoard } from "./feedback-board.ts";
import { type IconName, iconSvg } from "./icons.ts";
import { httpsUrl, safeUrl } from "./links.ts";
import { openAlexLines } from "./openalex-lines.ts";
import { OWNER_API } from "./owner.ts";
import type { StandoutBoard } from "./standout-board.ts";
import type { TagBoard } from "./tag-board.ts";
import type { TakeawayBoard } from "./takeaway-board.ts";
import type { Entry, ReadState } from "./types.ts";
import { linkAddresses, typeset } from "./typeset.ts";

function readToggles(
	entry: Entry,
	state: ReadState,
	onChange: (entry: Entry, depth: Depth) => void,
	views: (() => void)[],
) {
	if (entry.type !== "paper") return null;
	const choices: { depth: Depth; text: string; icon: IconName }[] = [
		{ depth: "abstract", text: "Abstract", icon: "letter-text" },
		{ depth: "paper", text: "Paper", icon: "newspaper" },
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
	// Bare http:// isn't an address
	const address = safe === null ? null : URL.parse(safe);
	if (safe === null || address === null) return null;
	const host = address.hostname.replace(/^www\./, "");
	const isArxiv = host === "arxiv.org" || host === "export.arxiv.org";
	return el("a", { href: safe }, isArxiv ? "the paper's first page" : host);
}

function acceptedLine(entry: Entry) {
	if (!hasText(entry.venue)) return null;
	const source = venueSourceLink(entry.venue_source);
	return el(
		"p",
		{ class: "entry__venue entry__venue--accepted" },
		`Accepted at ${entry.venue}`,
		source && " · ",
		source,
	);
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

	const alt = hasText(figure.alt) ? figure.alt : "Figure";
	const isSized = isSize(figure.width) && isSize(figure.height);
	const image = el("img", {
		// Set loading before src
		loading: "lazy",
		decoding: "async",
		referrerpolicy: isPaper ? null : "no-referrer",
		src: figure.src,
		alt: isPaper ? "Figure 1" : alt,
		// Reserve the image's box
		width: isSized ? String(figure.width) : null,
		height: isSized ? String(figure.height) : null,
		// Skip figures that can't load
		error: () => node.remove(),
	});
	const from = safeUrl(figure.from);
	const link =
		from &&
		el(
			"a",
			{
				class: "entry__figure-link",
				href: from,
				title: isPaper ? "Figure 1 in arXiv's HTML version" : "Open the post",
			},
			image,
		);
	const node = el("figure", { class: "entry__figure" }, link || image);
	if (hasText(figure.caption)) {
		const caption = el("figcaption", null, figure.caption);
		if (isPaper) typeset(caption);
		linkAddresses(caption);
		node.append(caption);
	}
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
	const host = URL.parse(url)?.host ?? "";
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

function markLink(kind: string, page: string, label: string, mark: Node) {
	return el(
		"a",
		{ class: kind, href: page, "aria-label": label, title: label },
		mark,
	);
}

// Unaltered per arXiv's guidelines
function arxivLogomark(page: string) {
	const mark = el("img", {
		class: "entry__arxiv-mark",
		src: siteFile("arxiv-logomark-small.svg"),
		alt: "arXiv",
	});
	return markLink("entry__arxiv", page, "arXiv abstract page", mark);
}

function preprintMark(server: string, page: string) {
	const host = URL.parse(page)?.hostname ?? "";
	if (host === "arxiv.org" || host.endsWith(".arxiv.org"))
		return arxivLogomark(page);
	const file = sourceIconFile(page);
	if (!file) return null;
	const mark = el("img", {
		class: "entry__preprint-icon",
		src: siteFile(`icons/${file}`),
		alt: "",
	});
	return markLink("entry__preprint", page, `${server} preprint page`, mark);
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

function titleLine(entry: Entry, links: ReturnType<typeof titleLinksOf>) {
	const { title: href, url, publishedPage, preprint } = links;
	return el(
		"h3",
		{ class: "entry__title" },
		entry.type !== "paper" && url !== null && sourceIcon(url),
		// A drag can select words
		href
			? el("a", { href: href, draggable: "false" }, entry.title)
			: entry.title,
		publishedPage !== null &&
			markLink(
				"entry__conference",
				publishedPage,
				"Published version",
				iconSvg("presentation"),
			),
		preprint !== null &&
			preprint.page !== href &&
			preprintMark(preprint.server, preprint.page),
	);
}

function venueLine(text: string) {
	const line = el("p", { class: "entry__venue" }, text);
	linkAddresses(line);
	return line;
}

function descriptionBox(description: unknown) {
	const text = el("p", null, String(description));
	linkAddresses(text);
	return el("div", { class: "entry__description" }, text);
}

function linksRow(entry: Entry, directUrl: string | null) {
	const links: HTMLElement[] = [];
	for (const link of entry.links ?? []) {
		if (!isJsonObject(link)) continue;
		const url = safeUrl(link.url);
		if (url === null) continue;
		// Skip a duplicate PDF link
		if (url === directUrl && link.label === "PDF") continue;
		links.push(el("a", { href: url }, String(link.label ?? "")));
	}
	if (links.length === 0) return null;
	return el("p", { class: "entry__links" }, ...links);
}

export function renderEntry(
	entry: Entry,
	controls: EntryControls | null,
	typesetting: Typesetting = "now",
) {
	const isPaper = entry.type === "paper";
	const links = titleLinksOf(entry);
	const publishedHeader = publishedLine(entry);
	const authors = (entry.authors ?? []).join(", ");
	const title = titleLine(entry, links);
	const abstract = entry.abstract
		? el("p", { class: "entry__abstract" }, String(entry.abstract))
		: null;
	function finishText() {
		// Only papers carry TeX
		if (isPaper) typeset(title);
		if (isPaper && abstract) typeset(abstract);
		if (!links.title) linkAddresses(title);
		if (abstract) linkAddresses(abstract);
	}
	if (typesetting === "now") finishText();

	const body = el(
		"div",
		{ class: "entry__body" },
		title,
		authors && el("p", { class: "entry__byline" }, authors),
		entry.published &&
			el(
				"p",
				{ class: "entry__date" },
				LONG_DATE.format(utcDay(entry.published)),
			),
		publishedHeader === null && acceptedLine(entry),
		entry.journal_ref
			? venueLine(`Journal reference: ${entry.journal_ref}`)
			: null,
		entry.comment ? venueLine(`Comments: ${entry.comment}`) : null,
		!isPaper && entry.description ? descriptionBox(entry.description) : null,
		abstract,
		openAlexLines(entry),
		figureNode(entry),
		linksRow(entry, links.direct),
	);
	const article = el(
		"article",
		{ class: controls ? "entry" : "entry entry--plain", id: entry.id },
		entry.pick === "surprise" &&
			el("p", { class: "entry__kicker" }, "Surprise"),
		el(
			"p",
			{ class: "entry__meta" },
			publishedHeader ?? metaLine(entry),
			entry.ad_hoc === true && el("span", { class: "entry__origin" }, "Ad hoc"),
		),
		body,
	);
	if (controls !== null) {
		const comments = controls.board.entryView(entry, { title, abstract });
		article.append(entryRail(entry, controls, comments), comments.column);
		controls.board.attach(comments, article);
	}
	if (typesetting === "on unfold") waitingTypeset.set(article, finishText);
	return article;
}

// New tab, with noopener
function chatLink(href: string, icon: IconName, name: string) {
	const link = el("a", {
		class: "rail-button discuss",
		href: href,
		target: "_blank",
		rel: "noopener noreferrer",
	});
	showRailIcon(link, icon, name);
	return link;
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
				showRailIcon(copy, "check", "Copied");
				announce("Copied", "quiet", COPIED_MS);
				window.clearTimeout(copiedTimer);
				copiedTimer = window.setTimeout(() => {
					showRailIcon(copy, "copy", "Copy");
				}, COPIED_MS);
			},
			() => {
				showRailIcon(copy, "x", "Copy failed");
				announce("Copy failed", "quiet", COPIED_MS);
			},
		);
	});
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
				chatLink(discussLink(entry), "messages-square", "Discuss"),
				chatLink(talkLink(entry), "audio-lines", "Talk about it"),
				controls.takeawayBoard.button(entry),
			),
			controls.tagBoard.toggles(entry),
		),
	);
}
