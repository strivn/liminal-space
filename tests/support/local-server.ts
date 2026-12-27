import assert from "node:assert/strict";
import http from "node:http";

export type Handler = (
	incoming: http.IncomingMessage,
	outgoing: http.ServerResponse,
) => void;

const open: http.Server[] = [];
const allowed = new Set<string>();

export function allowLocal(port: number): void {
	allowed.add(`127.0.0.1:${port}`);
	process.env.LIMINAL_ALLOW_LOCAL = [...allowed].join(",");
}

export function allowHost(hostAndPort: string): void {
	allowed.add(hostAndPort);
	process.env.LIMINAL_ALLOW_LOCAL = [...allowed].join(",");
}

async function listen(handler: Handler): Promise<string> {
	const server = http.createServer(handler);
	open.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address !== null && typeof address === "object");
	return `127.0.0.1:${address.port}`;
}

export async function serve(handler: Handler): Promise<string> {
	const host = await listen(handler);
	allowLocal(Number(host.split(":")[1]));
	return `http://${host}`;
}

// Refused by the guard
export async function serveUnlisted(handler: Handler): Promise<string> {
	const host = await listen(handler);
	allowed.delete(host);
	process.env.LIMINAL_ALLOW_LOCAL = [...allowed].join(",");
	return `http://${host}`;
}

export async function closeServers(): Promise<void> {
	for (const server of open.splice(0)) {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
}
