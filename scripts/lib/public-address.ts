import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { isLocalAddress } from "../../shared/local-address.ts";
import { errorCode } from "../../shared/narrow.ts";

export class FetchRefused extends Error {}

export async function publicAddress(
	text: string,
): Promise<{ address: string; port: string } | null> {
	// Backslash parses differently in curl
	// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point of this check
	if (/[\\\s\x00-\x1f\x7f]/.test(text)) {
		throw new FetchRefused(
			`"${text}" holds a backslash, a space or a control character`,
		);
	}
	const url = new URL(text);
	// URL keeps IPv6 brackets
	const host = url.hostname.replace(/^\[|\]$/g, "");
	let port = url.port;
	if (port === "" && url.protocol === "https:") {
		port = "443";
	}
	if (port === "") {
		port = "80";
	}
	// Test stand-ins only
	const allowed = (process.env.LIMINAL_ALLOW_LOCAL ?? "").split(",");
	if (allowed.includes(`${host}:${port}`)) {
		return null;
	}
	let addresses: LookupAddress[];
	try {
		addresses = await lookup(host, { all: true, verbatim: true });
	} catch (error) {
		throw new FetchRefused(
			`"${host}" could not be resolved (${errorCode(error)})`,
		);
	}
	for (const entry of addresses) {
		if (isLocalAddress(entry.address)) {
			throw new FetchRefused(`"${host}" is not on the public internet`);
		}
	}
	const first = addresses[0];
	if (first === undefined) {
		throw new FetchRefused(`"${host}" could not be resolved (no address)`);
	}
	return { address: first.address, port: port };
}
