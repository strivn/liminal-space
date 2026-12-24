import fs from "node:fs";
import path from "node:path";
import { expect } from "@playwright/test";
import { connectorToken, sendToWorker } from "../support/cloud.ts";
import { arxivStandIn } from "./morning.steps.ts";
import { runScript, Then, When, type World } from "./world.ts";

const answers = new WeakMap<World, string>();

async function callConnector(world: World, name: string, args: object) {
	const call = {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name: name, arguments: args },
	};
	const answer = await sendToWorker(
		world.cloud,
		"POST",
		"/liminal-space/mcp",
		{
			"Content-Type": "application/json",
			"Cf-Access-Jwt-Assertion": await connectorToken(world.cloud),
		},
		JSON.stringify(call),
	);
	expect(answer.status, answer.body).toBe(200);
	const text = JSON.parse(answer.body).result?.content?.[0]?.text;
	expect(typeof text, answer.body).toBe("string");
	return String(text);
}

When(
	/^Claude adds (?:it|that id) through the connector$/,
	async ({ world }) => {
		const ids = [arxivStandIn(world).id];
		answers.set(world, await callConnector(world, "add_papers", { ids: ids }));
	},
);

When("the owner asks Claude what happened", async ({ world }) => {
	answers.set(world, await callConnector(world, "get_add_results", {}));
});

Then("Claude is told that the paper wasn't added, and why", ({ world }) => {
	expect(answers.get(world)).toContain(
		`${arxivStandIn(world).id}: not added: not found on arXiv`,
	);
});

Then(
	"Claude is told it is queued and to check the page in a few minutes",
	({ world }) => {
		expect(answers.get(world)).toBe(
			"Queued 1 paper. Tell the user to check the page in a few minutes. " +
				"If something isn't there, get_add_results says why.",
		);
	},
);

// Mirrors add.yml steps in order
When("the add run carries the request out", async ({ world }) => {
	const arxiv = arxivStandIn(world);
	const digests = path.join(world.dir, "add", "digests.js");
	const results = path.join(world.dir, "add", "add-results.json");
	const pushOutput = path.join(world.dir, "add", "push-output.txt");
	const deployed = path.join(world.dir, "deploy", "digests.js");
	fs.mkdirSync(path.dirname(digests));
	fs.mkdirSync(path.dirname(deployed));
	const scripts = {
		ARXIV_API: arxiv.url,
		ARXIV_OAI: arxiv.url,
		ARXIV_HTML_BASE: `${new URL(arxiv.url).origin}/html`,
		ARXIV_HTML_STORE: path.join(world.dir, "html-store"),
		ARXIV_PAUSE_MS: "1",
		FIGURE_DELAY_MS: "0",
		TMPDIR: world.dir,
		LIMINAL_ALLOW_LOCAL: [arxiv.url, world.cloud.accessUrl]
			.map((address) => new URL(address).host)
			.join(","),
	};
	await runScript(world, "deploy/sync.ts", ["pull", "--database", digests]);
	await runScript(
		world,
		"deploy/add-requests.ts",
		["run", digests, results],
		scripts,
	);
	fs.writeFileSync(
		pushOutput,
		await runScript(world, "deploy/sync.ts", ["push", digests]),
	);
	await runScript(world, "deploy/add-requests.ts", [
		"report",
		results,
		"success",
		pushOutput,
	]);
	await runScript(world, "deploy/sync.ts", ["pull", "--database", deployed]);
	world.digestsFile = deployed;
});
