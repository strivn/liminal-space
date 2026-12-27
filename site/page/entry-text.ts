import { ADDED_TYPES } from "../../shared/entry-checks.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import { httpsUrl } from "./links.ts";
import type { Entry } from "./types.ts";

export function shownId(id: string): string {
	if (!id.startsWith("url:") || !URL.canParse(id.slice(4))) return id;
	return new URL(id.slice(4)).hostname.replace(/^www\./, "");
}

export function metaLine(entry: Entry): string {
	const parts = [entry.type, entry.source];
	if (ADDED_TYPES.includes(entry.type)) {
		const host = linkHost(entry);
		if (host !== String(entry.source ?? "").toLowerCase()) {
			parts.push(host);
		}
	} else {
		parts.push(shownId(entry.id));
	}
	return parts.filter(Boolean).join(" · ");
}

function linkHost(entry: Entry): string {
	if (typeof entry.url === "string" && URL.canParse(entry.url)) {
		return new URL(entry.url).hostname.replace(/^www\./, "");
	}
	return shownId(entry.id);
}

function oneLine(text: string): string {
	return text.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

export function referenceText(entry: Entry): string {
	return `${oneLine(entry.title)}; ID/DOI: ${entry.id}; URL: ${entry.url}`;
}

const ENTRY_NAMES: Record<string, string> = {
	paper: "paper",
	news: "news item",
	article: "article",
	report: "report",
};

export function discussText(entry: Entry): string {
	const name = ENTRY_NAMES[entry.type] || "entry";
	return (
		`${referenceText(entry)}\n\n` +
		`I want to discuss this ${name}. Read it first in full. If the liminal space connector is available, look this ` +
		`${name} up there too, to see my comments and takeaways on it. When we're done, ask me for my takeaway in my own ` +
		"words, point out what the discussion settled that my sentence misses, draft one question whose answer " +
		"is my takeaway, and save both with propose_takeaway after I agree."
	);
}

export function discussLink(entry: Entry): string {
	return `https://claude.ai/new?q=${encodeURIComponent(discussText(entry))}`;
}

export function talkLink(entry: Entry): string {
	return `https://chatgpt.com/?q=${encodeURIComponent(discussText(entry))}`;
}

function isPreprint(entry: Entry): boolean {
	const doi = isJsonObject(entry.preprint) ? entry.preprint.doi : undefined;
	return (
		typeof doi === "string" &&
		entry.id.toLowerCase() === `doi:${doi.toLowerCase()}`
	);
}

export function publishedPageOf(entry: Entry): string | null {
	if (entry.type !== "paper") return null;
	const cameraReady = isJsonObject(entry.camera_ready)
		? entry.camera_ready
		: null;
	const ownPage =
		(entry.id.startsWith("doi:") || entry.id.startsWith("url:")) &&
		!isPreprint(entry);
	return httpsUrl(cameraReady?.url) ?? (ownPage ? httpsUrl(entry.url) : null);
}

export function publishedLine(entry: Entry): string | null {
	const address = publishedPageOf(entry);
	if (address === null) return null;
	const cameraReady = isJsonObject(entry.camera_ready)
		? entry.camera_ready
		: null;
	const venue = [cameraReady?.venue, entry.venue, entry.source].find(
		(name) => typeof name === "string" && name !== "",
	);
	let doi: unknown = cameraReady?.doi;
	const isOwnPage = httpsUrl(cameraReady?.url) === null;
	if (typeof doi !== "string" && entry.id.startsWith("doi:") && isOwnPage)
		doi = entry.id.slice("doi:".length);
	const where =
		typeof doi === "string"
			? `doi:${doi}`
			: new URL(address).hostname.replace(/^www\./, "");
	const arxiv = entry.id.startsWith("arxiv:")
		? `arXiv ${entry.id.slice("arxiv:".length)}`
		: null;
	return [entry.type, venue, where, arxiv].filter(Boolean).join(" · ");
}
