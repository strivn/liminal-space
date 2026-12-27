import { afterEach, expect, test, vi } from "vitest";
import { closeServers, serveUnlisted } from "../support/local-server.ts";

vi.mock("node:dns/promises", async (original) => {
	const actual = await original<typeof import("node:dns/promises")>();
	return {
		...actual,
		lookup: async (host: string, options: object) => {
			if (host === "localhost") {
				return [{ address: "203.0.113.7", family: 4 }];
			}
			return actual.lookup(host, options);
		},
	};
});

// Its checked address is local
vi.mock("../../scripts/lib/public-address.ts", async (original) => {
	const actual =
		await original<typeof import("../../scripts/lib/public-address.ts")>();
	return {
		...actual,
		publicAddress: async (text: string) => {
			const { hostname, port } = new URL(text);
			return hostname === "publisher.test"
				? { address: "127.0.0.1", port: port }
				: actual.publicAddress(text);
		},
	};
});

const { request } = await import("../../scripts/lib/http.ts");

afterEach(closeServers);

test("security: a name that resolves to a local address after the check is never connected to", async () => {
	let reached = 0;
	const local = await serveUnlisted((_in, out) => {
		reached += 1;
		out.end("secret");
	});
	const port = new URL(local).port;
	const result = await request(`http://localhost:${port}/`, {
		timeoutMs: 1000,
	});
	expect("problem" in result).toBe(true);
	expect(reached).toBe(0);
});

test("security: a pinned request connects to the checked address and sends the publisher's host name", async () => {
	const local = await serveUnlisted((incoming, out) => {
		out.end(incoming.headers.host);
	});
	const host = `publisher.test:${new URL(local).port}`;
	const answer = await request(`http://${host}/paper`);
	expect("problem" in answer ? answer.problem : answer.text()).toBe(host);
});

test("a pinned answer with 100 KB of headers is read", async () => {
	const local = await serveUnlisted((_in, out) => {
		out.setHeader("content-security-policy", "a".repeat(100_000));
		out.end("article");
	});
	const { port } = new URL(local);
	const answer = await request(`http://publisher.test:${port}/`);
	expect("problem" in answer ? answer.problem : answer.text()).toBe("article");
});
