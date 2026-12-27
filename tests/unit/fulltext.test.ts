import { execFile, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import net from "node:net";
import { basename, dirname, join, relative, resolve } from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import CONSTANTS from "../../scripts/lib/constants.json" with { type: "json" };
import { closeServers, serve, serveUnlisted } from "../support/local-server.ts";
import { twoPagePdf } from "../support/pdf.ts";
import {
	removeTempFolders,
	scriptPath,
	tempFolder,
} from "../support/run-script.ts";

const SCRIPT = scriptPath("scout/web/fulltext.ts");
const REFUSING_PROXY = "http://127.0.0.1:9";
const HTML = "text/html; charset=utf-8";

afterEach(closeServers);
afterAll(removeTempFolders);

// The stand-in

type Answer = {
	status?: number;
	type?: string;
	body?: string | Buffer;
	location?: string;
	declaredLength?: number;
};
type Answerer = (path: string) => Answer | null;

const pdf = (id: string): Answer => ({
	type: "application/pdf",
	body: twoPagePdf(id),
});
const page = (body: string): Answer => ({
	body: `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n${body}\n</body>\n</html>\n`,
});
const movedTo = (location: string): Answer => ({ status: 302, location });

const FERRY = "The ferry timetable changes on Monday.";

const servesEverything: Answerer = (path) => {
	if (path.startsWith("/pdf/")) return pdf(path.slice("/pdf/".length));
	if (path.startsWith("/doi/")) return pdf("doi");
	if (path.startsWith("/news/")) return page(`<p>${FERRY}</p>`);
	return null;
};

async function standIn(answerFor: Answerer = servesEverything) {
	const paths: string[] = [];
	const agents = new Set<string | undefined>();
	const url = await serve((incoming, out) => {
		const path = String(incoming.url);
		paths.push(path);
		agents.add(incoming.headers["user-agent"]);
		const answer = answerFor(path) ?? { status: 404, body: "Not found" };
		out.setHeader("content-type", answer.type ?? HTML);
		if (answer.location !== undefined) {
			out.setHeader("location", answer.location);
		}
		if (answer.declaredLength !== undefined) {
			out.setHeader("content-length", answer.declaredLength);
			out.writeHead(200);
			out.flushHeaders();
			return;
		}
		out.writeHead(answer.status ?? 200);
		out.end(answer.body);
	});
	return { url: url, paths: paths, agents: agents };
}

// Runs

function filesUnder(folder: string): string[] {
	return readdirSync(folder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(folder, join(entry.parentPath, entry.name)))
		.sort();
}

type RunOptions = {
	cwd?: string;
	outDir?: string;
	env?: Record<string, string | undefined>;
};

async function run(url: string, item: string, options: RunOptions = {}) {
	const cwd = options.cwd ?? tempFolder("liminal-fulltext-unit-cwd-");
	const outDir = options.outDir ?? tempFolder("liminal-fulltext-unit-out-");
	const tmp = tempFolder("liminal-fulltext-unit-tmp-");
	const inCwd = filesUnder(cwd);
	const env = {
		...process.env,
		ARXIV_PDF_BASE: `${url}/pdf`,
		DOI_BASE: `${url}/doi`,
		TMPDIR: `${tmp}/`,
		LIMINAL_TMP: undefined,
		http_proxy: REFUSING_PROXY,
		https_proxy: REFUSING_PROXY,
		all_proxy: REFUSING_PROXY,
		HTTP_PROXY: REFUSING_PROXY,
		HTTPS_PROXY: REFUSING_PROXY,
		ALL_PROXY: REFUSING_PROXY,
		no_proxy: "127.0.0.1,localhost",
		NO_PROXY: "127.0.0.1,localhost",
		LIMINAL_ALLOW_LOCAL: new URL(url).host,
		...options.env,
	};
	const ended = await new Promise<{
		code: unknown;
		stdout: string;
		stderr: string;
	}>((done) => {
		execFile(
			process.execPath,
			[SCRIPT, item, outDir],
			{ cwd: cwd, env: env, timeout: 60_000 },
			(error, stdout, stderr) =>
				done({ code: error?.code ?? 0, stdout: stdout, stderr: stderr }),
		);
	});
	const written = resolve(cwd, outDir);
	return {
		...ended,
		outDir: written,
		left: [
			...(statSync(written, { throwIfNoEntry: false })?.isDirectory()
				? filesUnder(written)
				: []),
			...filesUnder(tmp),
			...filesUnder(cwd).filter((file) => !inCwd.includes(file)),
		],
	};
}

type Ran = Awaited<ReturnType<typeof run>>;

// Fails naming the reason only
function expectFailure(ran: Ran, reason: string) {
	expect(ran.stderr).toBe(`fulltext.ts: ${reason}\n`);
	expect(ran.code).toBe(1);
	expect(ran.stdout).toBe("");
	expect(ran.left).toEqual([]);
}

function textOf(ran: Ran): string {
	expect(ran.code, ran.stderr).toBe(0);
	const lines = ran.stdout.split("\n");
	expect(lines.slice(1), "one line on stdout").toEqual([""]);
	const printed = resolve(ran.outDir, "..", lines[0] ?? "");
	expect(realpathSync(dirname(printed))).toBe(realpathSync(ran.outDir));
	expect(basename(printed)).toMatch(/\.txt$/);
	return readFileSync(printed, "utf8").normalize("NFC");
}

// Items

test.each([
	["2507.11473", "/pdf/2507.11473"],
	["ARXIV:2507.11473", "/pdf/2507.11473"],
	["arXiv:2507.11473v2", "/pdf/2507.11473v2"],
	["0704.0001", "/pdf/0704.0001"],
	["2507.11473v12", "/pdf/2507.11473v12"],
	["math.GT/0309136", "/pdf/math.GT/0309136"],
	["http://arxiv.org/abs/2507.11473", "/pdf/2507.11473"],
	["https://www.arxiv.org/abs/2507.11473", "/pdf/2507.11473"],
	["https://arxiv.org/abs/hep-th/9901001#S2", "/pdf/hep-th/9901001"],
	["https://arxiv.org/pdf/2507.11473v2.pdf", "/pdf/2507.11473v2"],
	["https://arxiv.org/pdf/2507.11473.pdf?download=1", "/pdf/2507.11473"],
	["https://arxiv.org/abs/2507.11473v3?a=b#abstract", "/pdf/2507.11473v3"],
	["doi:10.1145/3442188.3445922", "/doi/10.1145/3442188.3445922"],
	["SITE/news/ferry.html?page=2", "/news/ferry.html?page=2"],
	["SITE/news/[1-5].html", "/news/[1-5].html"],
	["SITE/news/$(id)`id`;id", "/news/$(id)`id`;id"],
	["url:SITE/news/ferry.html", "/news/ferry.html"],
])(
	"%s is fetched once, from %s, with the shared user agent",
	async (item, path) => {
		const site = await standIn();
		const ran = await run(site.url, item.replace("SITE", site.url));
		expect(ran.code, ran.stderr).toBe(0);
		expect(site.paths).toEqual([path]);
		expect([...site.agents]).toEqual([CONSTANTS.userAgent]);
	},
);

const SAVED = tempFolder("liminal-fulltext-unit-saved-");
writeFileSync(join(SAVED, "report.pdf"), twoPagePdf("the saved report"));
writeFileSync(join(SAVED, "2507.11473"), twoPagePdf("the local copy"));
writeFileSync(join(SAVED, "secret.html"), "<p>Secret saved page</p>");

test.each([
	"2507.114",
	"x2507.11473",
	"2507.11473x",
	"2507.11473\n",
	"arxiv:hello",
	"ftp://example.com/a.pdf",
	"url:example.com/news/ferry.html",
	"url:",
	"-",
	"-KCONFIG",
	"url:-KCONFIG",
	`${SAVED}/report.pdf`,
	"report.pdf",
])(
	"security: %j is refused, and nothing is fetched, read or written",
	async (item) => {
		const site = await standIn();
		const config = join(SAVED, "curlrc");
		writeFileSync(config, `url = "${site.url}/injected"\n`);
		const named = item.replace("CONFIG", config);
		expectFailure(
			await run(site.url, named, { cwd: SAVED }),
			`"${named}" is not an arXiv id, URL, doi: or url:`,
		);
		expect(site.paths).toEqual([]);
	},
);

test('security: "doi:-K<curl config file>" is asked for on doi.org, and curl never reads the file', async () => {
	const site = await standIn();
	const config = join(SAVED, "curlrc");
	writeFileSync(config, `url = "${site.url}/injected"\n`);
	const ran = await run(site.url, `doi:-K${config}`);
	expect(ran.code, ran.stderr).toBe(0);
	expect(site.paths).toEqual([`/doi/-K${config}`]);
});

test("security: a file named like an arXiv id is not read: the id is fetched from arXiv", async () => {
	const site = await standIn();
	const text = textOf(await run(site.url, "2507.11473", { cwd: SAVED }));
	expect(text).toContain("Page one of 2507.11473");
	expect(text).not.toContain("the local copy");
	expect(site.paths).toEqual(["/pdf/2507.11473"]);
});

// Failures

const notHttp = (address: string) =>
	`redirect to ${address}, which is not an http or https address`;
const METADATA = "http://169.254.169.254/latest/meta-data";

test.each<[string, string, string, Answer | null, string]>([
	["an HTTP error", "SITE/news/x", "/news/x", { status: 500 }, "HTTP 500"],
	["a missing DOI", "doi:10.1/x", "/doi/10.1/x", null, "HTTP 404"],
	["a missing arXiv id", "2507.99999", "/pdf/2507.99999", null, "HTTP 404"],
	[
		"security: more than 100 MB declared",
		"SITE/news/x",
		"/news/x",
		{ declaredLength: 101 * 1024 * 1024 },
		"larger than 100 MB",
	],
	[
		"security: a redirect to a file",
		"SITE/news/x",
		"/news/x",
		movedTo(`file://${SAVED}/secret.html`),
		notHttp(`file://${SAVED}/secret.html`),
	],
	[
		"security: a DOI's redirect to a file",
		"doi:10.1/x",
		"/doi/10.1/x",
		movedTo(`file://${SAVED}/report.pdf`),
		notHttp(`file://${SAVED}/report.pdf`),
	],
	[
		"security: a redirect to a private address",
		"SITE/news/x",
		"/news/x",
		movedTo(METADATA),
		`redirect to ${METADATA}: "169.254.169.254" is not on the public internet`,
	],
])(
	"%s is named with the address asked for, and no file is left",
	async (_what, item, path, answer, reason) => {
		const site = await standIn((asked) => (asked === path ? answer : null));
		const ran = await run(site.url, item.replace("SITE", site.url));
		expectFailure(ran, `could not fetch ${site.url}${path}: ${reason}`);
		expect(site.paths).toEqual([path]);
	},
);

test("security: a redirect to an ftp:// address fails, and no connection is made to it", async () => {
	let connections = 0;
	const ftp = net.createServer((socket) => {
		connections += 1;
		socket.destroy();
	});
	await new Promise<void>((done) => ftp.listen(0, "127.0.0.1", done));
	const { port } = ftp.address() as net.AddressInfo;
	const target = `ftp://127.0.0.1:${port}/a.pdf`;
	try {
		const site = await standIn(() => movedTo(target));
		const url = `${site.url}/news/moved.html`;
		expectFailure(
			await run(site.url, url),
			`could not fetch ${url}: ${notHttp(target)}`,
		);
		expect(connections).toBe(0);
	} finally {
		ftp.close();
	}
});

test("limit: 5 redirects are followed and a sixth is refused before the page after it is asked for", async () => {
	const site = await standIn((path) => {
		const left = Number(/^\/hop\/(\d)$/.exec(path)?.[1] ?? 0);
		return left > 0 ? movedTo(`/hop/${left - 1}`) : page(`<p>${FERRY}</p>`);
	});
	expect(textOf(await run(site.url, `${site.url}/hop/5`))).toContain(FERRY);
	const url = `${site.url}/hop/6`;
	expectFailure(
		await run(site.url, url),
		`could not fetch ${url}: too many redirects (more than 5)`,
	);
	expect(site.paths.filter((path) => path === "/hop/0")).toHaveLength(1);
});

test.each([
	["a name of this machine", "http://liminal-test.localhost:8765/a", false],
	["this machine", "SITE/a", false],
	["another port than the allowed one", "OTHER/a", true],
])(
	"security: %s is refused as not on the public internet, and nothing is fetched",
	async (_what, address, siteIsAllowed) => {
		const site = await standIn();
		let reached = 0;
		const other = await serveUnlisted((_incoming, out) => {
			reached += 1;
			out.end("secret");
		});
		const url = address.replace("SITE", site.url).replace("OTHER", other);
		const env = siteIsAllowed ? {} : { LIMINAL_ALLOW_LOCAL: undefined };
		expectFailure(
			await run(site.url, url, { env: env }),
			`could not fetch ${url}: "${new URL(url).hostname}" is not on the public internet`,
		);
		expect(site.paths).toEqual([]);
		expect(reached).toBe(0);
	},
);

// Text

test("a DOI that redirects to an http address gives the text of the PDF it lands on", async () => {
	const site = await standIn((path) =>
		path === "/doi/10.1234/moved"
			? movedTo("/papers/landing.pdf")
			: pdf("the landing paper"),
	);
	const text = textOf(await run(site.url, "doi:10.1234/moved"));
	expect(text).toContain("Page one of the landing paper");
	expect(site.paths).toEqual(["/doi/10.1234/moved", "/papers/landing.pdf"]);
});

test.each([
	["Latin-1 bytes in its path", "/news/caf\xe9", "/news/caf%e9"],
	["GBK bytes in its query", "/news/a?t=\xc4\xe3", "/news/a?t=%c4%e3"],
])(
	"a redirect to a full address with %s is followed to those bytes",
	async (_what, target, asked) => {
		const site: Awaited<ReturnType<typeof standIn>> = await standIn((path) =>
			path === "/moved" ? movedTo(`${site.url}${target}`) : page(FERRY),
		);
		expect(textOf(await run(site.url, `${site.url}/moved`))).toContain(FERRY);
		expect(site.paths).toEqual(["/moved", asked]);
	},
);

test("arXiv answering with a web page instead of a PDF is reported, and no file is left", async () => {
	const site = await standIn(() => page("<h1>Rate exceeded</h1>"));
	expectFailure(
		await run(site.url, "https://arxiv.org/abs/2507.11473"),
		`arXiv gave something that isn't a PDF for 2507.11473: ${site.url}/pdf/2507.11473`,
	);
});

test.each([
	"ENABLE JAVASCRIPT AND COOKIES TO CONTINUE",
	"Just a moment...",
	"Checking your browser before accessing the site.",
	"Attention Required! | Cloudflare",
	"Please enable cookies.",
	"Verify you are human by completing the action below.",
])(
	"a short page reading %j is refused as a page that asks for JavaScript or cookies",
	async (text) => {
		const site = await standIn(() => page(`<p>${text}</p>`));
		const url = `${site.url}/news/guarded.html`;
		expectFailure(
			await run(site.url, url),
			`${url} answered with a page that asks for JavaScript or cookies, not the article`,
		);
	},
);

const CAFE = "Café crème — l’été, naïve";
// CAFE in windows-1252
const CAFE_BYTES = "Caf\xe9 cr\xe8me \x97 l\x92\xe9t\xe9, na\xefve";
const windows1252 = (type: string, meta: string): Answer => ({
	type: type,
	body: Buffer.from(
		`<html><head>${meta}</head><body><p>${CAFE_BYTES}</p></body></html>`,
		"latin1",
	),
});

test.each<[string, Answer, string]>([
	[
		"an article that says just a moment",
		page("<p>Just a moment, said the minister, before the vote.</p>"),
		"Just a moment, said the minister",
	],
	[
		"windows-1252 named by <meta http-equiv>",
		windows1252(
			"text/html",
			'<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">',
		),
		CAFE,
	],
	[
		"windows-1252 named by a <meta> with a < in an attribute",
		windows1252("text/html", '<meta name="a<b" charset="windows-1252">'),
		CAFE,
	],
	[
		"a page of more than 3,000 characters that says Just a moment...",
		page(`<p>Just a moment... ${"word ".repeat(600)}</p>`),
		"Just a moment...",
	],
	[
		"windows-1252 named by the header, over the page's own <meta charset>",
		windows1252("text/html; charset=windows-1252", '<meta charset="utf-8">'),
		CAFE,
	],
])("a page's text is read: %s", async (_what, answer, expected) => {
	const site = await standIn(() => answer);
	const ran = await run(site.url, `${site.url}/news/a.html`);
	expect(textOf(ran)).toContain(expected);
});

// Files

test("a PDF is kept beside its text, a page leaves only its text, and a long name is cut to 80 characters", async () => {
	const site = await standIn();
	const paper = await run(site.url, "doi:10.1145/3442188.3445922");
	textOf(paper);
	expect(paper.left).toEqual([
		"doi_10.1145_3442188.3445922.pdf",
		"doi_10.1145_3442188.3445922.txt",
	]);
	const url = `${site.url}/news/${"a".repeat(200)}.html`;
	const article = await run(site.url, url);
	textOf(article);
	const name = url.replace(/[^\w.-]/g, "_").slice(0, 80);
	expect(article.left).toEqual([`${name}.txt`]);
});

test("a PDF known only by its content type is read and kept as a PDF", async () => {
	const site = await standIn(() => ({
		type: "application/pdf",
		body: Buffer.concat([Buffer.from("\n"), twoPagePdf("a late start")]),
	}));
	const ran = await run(site.url, "doi:10.1/late");
	expect(textOf(ran)).toContain("Page one of a late start");
	expect(ran.left).toEqual(["doi_10.1_late.pdf", "doi_10.1_late.txt"]);
});

test('an output folder named "-out" is taken as a folder', async () => {
	const site = await standIn();
	const cwd = tempFolder("liminal-fulltext-unit-cwd-");
	const ran = await run(site.url, `${site.url}/news/ferry.html`, {
		cwd: cwd,
		outDir: "-out",
	});
	expect(ran.outDir).toBe(join(cwd, "-out"));
	expect(textOf(ran)).toContain(FERRY);
	expect(filesUnder(ran.outDir)).toHaveLength(1);
});

test.skipIf(process.platform !== "darwin")(
	"an output folder in /private/tmp is allowed",
	async () => {
		const site = await standIn();
		const dir = mkdtempSync("/private/tmp/liminal-fulltext-unit-private-");
		try {
			const ran = await run(site.url, "2507.11473", { outDir: dir });
			expect(textOf(ran)).toContain("Page one of 2507.11473");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	},
);

test("security: an output folder outside the temporary folders is refused before anything is fetched or written", async () => {
	const site = await standIn();
	const dir = join(import.meta.dirname, "not-a-temporary-folder");
	try {
		const ran = await run(site.url, "2507.11473", { outDir: dir });
		expect(ran.code).not.toBe(0);
		expect(ran.stderr).toMatch(/is not inside TMPDIR or /);
		expect(existsSync(dir)).toBe(false);
		expect(site.paths).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("security: a link in TMPDIR that leads out of it is refused, naming where it leads", async () => {
	const site = await standIn();
	const tmp = tempFolder("liminal-fulltext-unit-link-");
	const target = join(import.meta.dirname, "not-a-temporary-folder");
	symlinkSync(import.meta.dirname, join(tmp, "link"));
	const ran = await run(site.url, "2507.11473", {
		outDir: join(tmp, "link", "not-a-temporary-folder"),
		env: { TMPDIR: tmp },
	});
	expect(ran.code).toBe(1);
	expect(ran.stderr).toContain(
		`it resolves to ${realpathSync(import.meta.dirname)}`,
	);
	expect(existsSync(target)).toBe(false);
	expect(site.paths).toEqual([]);
});

test("security: a folder whose name only starts with TMPDIR's is refused", async () => {
	const site = await standIn();
	const dir = `${import.meta.dirname}-beside`;
	try {
		const ran = await run(site.url, "2507.11473", {
			outDir: dir,
			env: { TMPDIR: import.meta.dirname },
		});
		expect(ran.code).toBe(1);
		expect(ran.stderr).toMatch(/is not inside TMPDIR or /);
		expect(site.paths).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test.each<[string, (folder: string, name: string) => void]>([
	["the output folder is a file", (folder) => writeFileSync(folder, "")],
	[
		"the output folder is a link that leads nowhere",
		(folder) => symlinkSync(`${folder}-missing`, folder),
	],
	[
		"the output folder is read-only",
		(folder) => {
			mkdirSync(folder);
			chmodSync(folder, 0o555);
		},
	],
	[
		"the text file's path is a folder",
		(folder, name) => mkdirSync(join(folder, name), { recursive: true }),
	],
])("%s: one line says the file could not be written", async (_what, make) => {
	const site = await standIn();
	const url = `${site.url}/news/ferry.html`;
	const name = `${url.replace(/[^\w.-]/g, "_")}.txt`;
	const folder = join(tempFolder("liminal-fulltext-unit-blocked-"), "out");
	make(folder, name);
	const ran = await run(site.url, url, { outDir: folder });
	expect(ran.stderr).toMatch(/^fulltext\.ts: could not write .+\n$/);
	expect(ran.code).toBe(1);
	expect(ran.stdout).toBe("");
});

test("security: a link at the PDF's path is replaced, and the file it leads to keeps its content", async () => {
	const site = await standIn();
	const outDir = tempFolder("liminal-fulltext-unit-out-");
	const target = join(tempFolder("liminal-fulltext-unit-target-"), "kept");
	writeFileSync(target, "kept");
	symlinkSync(target, join(outDir, "2507.11473.pdf"));
	textOf(await run(site.url, "2507.11473", { outDir: outDir }));
	expect(readFileSync(target, "utf8")).toBe("kept");
	expect(filesUnder(outDir)).toContain("2507.11473.pdf");
});

function writeProgram(folder: string, name: string, body: string) {
	writeFileSync(join(folder, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

test("security: curl connects to the checked address, on the first request and after a redirect", async () => {
	const bin = tempFolder("liminal-fulltext-unit-bin-");
	const log = join(bin, "log");
	writeProgram(
		bin,
		"curl",
		`echo "$@" | grep -o -e '--connect-to.*' >> '${log}'
case "$*" in
*first*) printf '302\\n\\nhttps://[2606:4700:4700::1111]/second\\n' >&2 ;;
*) printf '200\\ntext/html\\n\\n' >&2; echo '<p>${FERRY}</p>' ;;
esac`,
	);
	const site = await standIn();
	const ran = await run(site.url, "http://8.8.8.8/first", {
		env: { PATH: `${bin}:${process.env.PATH}` },
	});
	expect(textOf(ran)).toContain(FERRY);
	expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
		"--connect-to ::8.8.8.8:80 -- http://8.8.8.8/first",
		"--connect-to ::[2606:4700:4700::1111]:443 -- https://[2606:4700:4700::1111]/second",
	]);
});

test("limit: curl stops a download at the time limit", async () => {
	const bin = tempFolder("liminal-fulltext-unit-bin-");
	writeProgram(
		bin,
		"curl",
		`case " $* " in
*" -m ${CONSTANTS.curlTimeoutSeconds} "*) printf '000\\n\\n\\ntimed out' >&2; exit 28 ;;
esac
printf '200\\ntext/html\\n\\n' >&2`,
	);
	const site = await standIn();
	const url = `${site.url}/news/slow.html`;
	expectFailure(
		await run(site.url, url, { env: { PATH: `${bin}:${process.env.PATH}` } }),
		`could not fetch ${url}: timed out`,
	);
});

test("a machine without curl is reported in one line", async () => {
	const bin = tempFolder("liminal-fulltext-unit-bin-");
	symlinkSync("/usr/bin/getconf", join(bin, "getconf"));
	const site = await standIn();
	const url = `${site.url}/news/a.html`;
	expectFailure(
		await run(site.url, url, { env: { PATH: bin } }),
		`could not fetch ${url}: spawnSync curl ENOENT`,
	);
});

test("curl's own error text keeps its characters outside ASCII", async () => {
	const bin = tempFolder("liminal-fulltext-unit-bin-");
	writeProgram(bin, "curl", "printf '000\\n\\n\\nno host 例子' >&2; exit 6");
	const site = await standIn();
	const url = `${site.url}/news/a.html`;
	expectFailure(
		await run(site.url, url, { env: { PATH: `${bin}:${process.env.PATH}` } }),
		`could not fetch ${url}: no host 例子`,
	);
});

test("security: a .curlrc file in the home folder is ignored", async () => {
	const site = await standIn();
	const home = tempFolder("liminal-fulltext-unit-home-");
	writeFileSync(join(home, ".curlrc"), `url = "${site.url}/injected"\n`);
	const ran = await run(site.url, `${site.url}/news/ferry.html`, {
		env: { HOME: home, CURL_HOME: home },
	});
	expect(textOf(ran)).toContain(FERRY);
	expect(site.paths).toEqual(["/news/ferry.html"]);
});

test("limit: a download that passes 100 MB without declaring its size is stopped", async () => {
	const url = await serve((_incoming, out) => {
		const part = Buffer.alloc(1024 * 1024);
		const send = () => {
			while (out.write(part));
			out.once("drain", send);
		};
		send();
	});
	expectFailure(
		await run(url, `${url}/endless`),
		`could not fetch ${url}/endless: larger than 100 MB`,
	);
});

test("a converter that runs past its time limit is stopped", async () => {
	const bin = tempFolder("liminal-fulltext-unit-bin-");
	// Marks this test's sleeps
	const mark = `${process.pid}${Date.now() % 100_000}`;
	const pageConverter = process.platform === "darwin" ? "textutil" : "w3m";
	for (const name of ["pdftotext", pageConverter]) {
		writeProgram(bin, name, `exec sleep 30.1${mark}`);
	}
	const site = await standIn();
	const env = {
		PATH: `${bin}:${process.env.PATH}`,
		CONVERTER_TIMEOUT_SECONDS: "1",
	};
	const started = Date.now();
	for (const [item, converter] of [
		["2507.11473", "pdftotext"],
		[`${site.url}/news/ferry.html`, pageConverter],
	] as const) {
		const ran = await run(site.url, item, { env: env });
		expect(ran.code, ran.stderr).toBe(1);
		expect(ran.stderr).toContain(
			`fulltext.ts: ${converter} ran more than 1 seconds`,
		);
		expect(ran.stdout).toBe("");
		expect(filesUnder(ran.outDir)).toEqual([]);
		const running = spawnSync("pgrep", ["-f", `sleep 30.1${mark}`]);
		expect(running.status, String(running.stdout)).toBe(1);
	}
	expect(Date.now() - started, "ended long before 30 s").toBeLessThan(15_000);
});
