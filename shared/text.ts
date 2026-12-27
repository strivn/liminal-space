import { isJsonObject } from "./narrow.ts";

export const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;
const TRACKING_PARAMETERS = ["fbclid", "gclid", "msclkid", "mc_cid", "mc_eid"];

export function hasText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

export function isRealDate(text: string) {
	const date = new Date(`${text}T00:00:00Z`);
	if (Number.isNaN(date.getTime())) {
		return false;
	}
	return date.toISOString().slice(0, 10) === text;
}

export function isDay(value: unknown): value is string {
	return (
		typeof value === "string" && DATE_FORMAT.test(value) && isRealDate(value)
	);
}

export function hasControlCharacter(value: string) {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point of this check
	return /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value);
}

const ESCAPE_SEQUENCE =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape sequences is the point
	/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;

export function withoutControlCharacters(text: string): string {
	return (
		text
			.replace(ESCAPE_SEQUENCE, "")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
			.replace(/[\x00-\x1f\x7f-\x9f]/g, "")
	);
}

export function cutAtWord(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const cut = text.slice(0, max - 1);
	const lastSpace = cut.lastIndexOf(" ");
	if (lastSpace > 0) {
		return `${cut.slice(0, lastSpace)}…`;
	}
	return `${cut}…`;
}

export function isHttpUrl(value: unknown): value is string {
	if (typeof value !== "string") {
		return false;
	}
	// Refuse space and control characters
	if (/\s/.test(value) || hasControlCharacter(value)) {
		return false;
	}
	const parsed = URL.parse(value);
	if (parsed === null) {
		return false;
	}
	return parsed.protocol === "http:" || parsed.protocol === "https:";
}

export function isHttpsUrl(value: unknown): value is string {
	return isHttpUrl(value) && value.startsWith("https:");
}

// One character per byte
export function percentEncodeBytes(latin1: string): string {
	return latin1.replace(
		/[\x80-\xff]/g,
		(byte) => `%${byte.charCodeAt(0).toString(16)}`,
	);
}

export function linkLabel(item: unknown, place: string): string {
	if (!isJsonObject(item)) {
		return place;
	}
	if (isHttpUrl(item.url)) {
		return item.url;
	}
	if (hasText(item.title) && !hasControlCharacter(item.title)) {
		return `"${item.title}"`;
	}
	return place;
}

function isTrackingParameter(name: string) {
	const lower = name.toLowerCase();
	return lower.startsWith("utm_") || TRACKING_PARAMETERS.includes(lower);
}

export function normalizeUrl(url: string): string {
	const parsed = URL.parse(url);
	if (
		parsed === null ||
		(parsed.protocol !== "http:" && parsed.protocol !== "https:")
	) {
		return url;
	}
	const host = parsed.host.replace(/^www\./, "");
	let path = parsed.pathname;
	if (path.endsWith("/")) {
		path = path.slice(0, -1);
	}
	const kept = new URLSearchParams();
	for (const [name, value] of parsed.searchParams) {
		if (!isTrackingParameter(name)) {
			kept.append(name, value);
		}
	}
	let query = kept.toString();
	if (query !== "") {
		query = `?${query}`;
	}
	return `https://${host}${path}${query}`;
}
