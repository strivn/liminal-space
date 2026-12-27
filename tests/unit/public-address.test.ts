import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

const resolved = vi.hoisted(() => new Map<string, string[]>());
vi.mock("node:dns/promises", () => ({
	lookup: async (host: string) =>
		(resolved.get(host) || [host]).map((address) => ({
			address: address,
			family: 4,
		})),
}));

const { FetchRefused, publicAddress } = await import(
	"../../scripts/lib/public-address.ts"
);

afterEach(() => resolved.clear());

test("security: a public address is given back with its port, 443 for https and 80 for http", async () => {
	assert.deepEqual(await publicAddress("https://8.8.8.8/paper.pdf"), {
		address: "8.8.8.8",
		port: "443",
	});
	assert.deepEqual(await publicAddress("http://8.8.8.8/paper.pdf"), {
		address: "8.8.8.8",
		port: "80",
	});
});

test("security: a name is refused when any address it resolves to is local, whatever the order", async () => {
	for (const addresses of [
		["8.8.8.8", "127.0.0.1"],
		["10.0.0.1", "8.8.8.8"],
	]) {
		resolved.set("papers.example", addresses);
		await assert.rejects(
			publicAddress("https://papers.example/paper.pdf"),
			(error) =>
				error instanceof FetchRefused &&
				error.message === '"papers.example" is not on the public internet',
		);
	}
});

test("security: an address holding a backslash, a space or a control character is refused", async () => {
	for (const address of [
		"http://8.8.8.8\\@127.0.0.1/",
		"http://8.8.8.8/a b",
		"http://8.8.8.8/\n",
	]) {
		await assert.rejects(publicAddress(address), FetchRefused, address);
	}
});
