import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const SHARED = resolve(import.meta.dirname, "../../shared");
const SCRIPTS = resolve(import.meta.dirname, "../../scripts");
const LIB = join(SCRIPTS, "lib");
const SCOUT = join(SCRIPTS, "scout");

test("shared/ imports nothing from scripts/, site/ or worker/", () => {
	const outside: string[] = [];
	for (const name of readdirSync(SHARED).filter((n) => n.endsWith(".ts"))) {
		const source = readFileSync(join(SHARED, name), "utf8");
		for (const match of source.matchAll(/from "(\.[^"]*)"/g)) {
			const target = resolve(SHARED, match[1] ?? "");
			if (!target.startsWith(SHARED + sep)) {
				outside.push(`${name} imports ${match[1]}`);
			}
		}
	}
	assert.deepEqual(outside, []);
});

function tsFiles(folder: string): string[] {
	return readdirSync(folder, { recursive: true, encoding: "utf8" })
		.filter((name) => name.endsWith(".ts"))
		.map((name) => join(folder, name));
}

function importTargets(file: string): string[] {
	const source = readFileSync(file, "utf8");
	// Static, bare and dynamic imports
	const imports = /(?:\bfrom|\bimport)\s*\(?\s*"(\.[^"]*)"/g;
	return [...source.matchAll(imports)].map((match) =>
		resolve(join(file, ".."), match[1] ?? ""),
	);
}

const inside = (folder: string, file: string) => file.startsWith(folder + sep);
const name = (file: string) => relative(SCRIPTS, file);

const PROGRAMS = tsFiles(SCRIPTS).filter(
	(file) =>
		!inside(LIB, file) &&
		/^if \(import\.meta\.main\)/m.test(readFileSync(file, "utf8")),
);

test("no program in scripts/ imports another program", () => {
	assert.ok(PROGRAMS.length > 0, "found no program");
	const edges = tsFiles(SCRIPTS).flatMap((file) =>
		importTargets(file)
			.filter((target) => PROGRAMS.includes(target))
			.map((target) => `${name(file)} imports ${name(target)}`),
	);
	assert.deepEqual(edges, []);
});

test("scripts/lib imports only scripts/lib and shared/", () => {
	const edges = tsFiles(LIB).flatMap((file) =>
		importTargets(file)
			.filter((target) => !inside(LIB, target) && !inside(SHARED, target))
			.map((target) => `${name(file)} imports ${name(target)}`),
	);
	assert.deepEqual(edges, []);
});

test("only scripts/scout imports from scripts/scout", () => {
	const edges = tsFiles(SCRIPTS)
		.filter((file) => !inside(SCOUT, file))
		.flatMap((file) =>
			importTargets(file)
				.filter((target) => inside(SCOUT, target))
				.map((target) => `${name(file)} imports ${name(target)}`),
		);
	assert.deepEqual(edges, []);
});

test("scripts/lib never calls process.exit, except cli.ts", () => {
	// Comment lines are skipped
	const codeOf = (file: string) =>
		readFileSync(file, "utf8")
			.split("\n")
			.filter((line) => !line.trim().startsWith("//"))
			.join("\n");
	const callers = tsFiles(LIB)
		.filter((file) => name(file) !== join("lib", "cli.ts"))
		.filter((file) => /process\.exit\(/.test(codeOf(file)))
		.map(name);
	assert.deepEqual(callers, []);
});

test("describe.ts does not import the HTTP helper in scripts/lib/http.ts", () => {
	const describe = join(SCOUT, "web", "describe.ts");
	assert.ok(!importTargets(describe).includes(join(LIB, "http.ts")));
});

const PROD_FOLDERS = ["scripts", "shared", "site", "worker/src"];
const ALL_FOLDERS = [...PROD_FOLDERS, "tests"];

// Strip comments, keep strings intact
function stripComments(source: string): string {
	let out = "";
	let i = 0;
	const n = source.length;
	while (i < n) {
		const ch = source[i] ?? "";
		const next = source[i + 1] ?? "";
		if (ch === "\\") {
			out += ch + next;
			i += 2;
			continue;
		}
		if (ch === "/" && next === "/") {
			while (i < n && source[i] !== "\n") {
				i += 1;
			}
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
				if (source[i] === "\n") {
					out += "\n";
				}
				i += 1;
			}
			i += 2;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			const quote = ch;
			out += ch;
			i += 1;
			while (i < n) {
				const c = source[i] ?? "";
				out += c;
				i += 1;
				if (c === "\\" && i < n) {
					out += source[i] ?? "";
					i += 1;
				} else if (c === quote) {
					break;
				}
			}
			continue;
		}
		out += ch;
		i += 1;
	}
	return out;
}

function resolveModule(fromFile: string, specifier: string): string | null {
	if (!specifier.startsWith(".")) {
		return null;
	}
	const target = resolve(dirname(fromFile), specifier);
	return target.endsWith(".js") ? `${target.slice(0, -3)}.ts` : target;
}

function namedExportsOf(code: string): string[] {
	const symbols: string[] = [];
	const decl =
		/^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|type|interface)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
	for (const match of code.matchAll(decl)) {
		if (match[1]) {
			symbols.push(match[1]);
		}
	}
	const list =
		/^export\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*["']([^"']+)["'])?/gm;
	for (const match of code.matchAll(list)) {
		for (const item of (match[1] ?? "").split(",")) {
			const cleaned = item.trim().replace(/^type\s+/, "");
			if (!cleaned) {
				continue;
			}
			const parts = cleaned.split(/\s+as\s+/);
			const exported = (parts[1] ?? parts[0] ?? "").trim();
			if (exported) {
				symbols.push(exported);
			}
		}
	}
	return symbols;
}

// Read bundle and Worker entrypoints
function runtimeEntrypoints(): Set<string> {
	const entries = new Set<string>();
	const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
		scripts?: { build?: string };
	};
	const build = pkg.scripts?.build ?? "";
	for (const match of build.matchAll(/\b([A-Za-z0-9_./-]+\.ts)\b/g)) {
		if (match[1]) {
			entries.add(resolve(ROOT, match[1]));
		}
	}
	const wrangler = readFileSync(join(ROOT, "wrangler.jsonc"), "utf8");
	const main = wrangler.match(/"main"\s*:\s*"([^"]+)"/);
	if (main?.[1]) {
		entries.add(resolve(ROOT, main[1]));
	}
	return entries;
}

test("every production export has an external importer", () => {
	const tsIn = (folder: string) =>
		tsFiles(join(ROOT, folder)).filter((file) => !file.endsWith(".d.ts"));
	const prodFiles = PROD_FOLDERS.flatMap(tsIn).sort();
	const allFiles = ALL_FOLDERS.flatMap(tsIn).sort();
	const prodSet = new Set(prodFiles);

	const codeByFile = new Map<string, string>();
	for (const file of allFiles) {
		codeByFile.set(file, stripComments(readFileSync(file, "utf8")));
	}

	const namedImports = new Map<string, Set<string>>();
	const looseImporters = new Map<string, Set<string>>();
	const starReexports = new Set<string>();

	const markNamed = (target: string | null, symbol: string) => {
		if (target === null || !prodSet.has(target)) {
			return;
		}
		let set = namedImports.get(target);
		if (!set) {
			set = new Set();
			namedImports.set(target, set);
		}
		set.add(symbol);
	};

	const markLoose = (target: string | null, importer: string) => {
		if (target === null || !prodSet.has(target) || target === importer) {
			return;
		}
		let set = looseImporters.get(target);
		if (!set) {
			set = new Set();
			looseImporters.set(target, set);
		}
		set.add(importer);
	};

	const namedClause =
		/\b(?:import|export)\s+(?:type\s+)?(?:[A-Za-z_$][A-Za-z0-9_$]*\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
	const namespaceImport =
		/\bimport\s+(?:type\s+)?\*\s*as\s+[A-Za-z_$][A-Za-z0-9_$]*\s+from\s*["']([^"']+)["']/g;
	const starExport =
		/\bexport\s+(?:type\s+)?\*\s*(?:as\s+[A-Za-z_$][A-Za-z0-9_$]*\s+)?from\s*["']([^"']+)["']/g;
	const dynamicImport = /\bimport\(\s*["']([^"']+)["']\s*\)/g;
	const workerLoader =
		/\bworkerModule(?:<[\s\S]*?>)?\(\s*["']([^"']+)["']\s*\)/g;
	const workerFileUrl =
		/pathToFileURL\(\s*(?:path\.)?join\(\s*ROOT\s*,\s*["']worker["']\s*,\s*["']src["']\s*,\s*["']([^"']+)["']\s*\)/g;

	for (const file of allFiles) {
		const code = codeByFile.get(file) ?? "";
		for (const match of code.matchAll(namedClause)) {
			const target = resolveModule(file, match[2] ?? "");
			if (target === null || target === file) {
				continue;
			}
			for (const item of (match[1] ?? "").split(",")) {
				const cleaned = item.trim().replace(/^type\s+/, "");
				const original = (cleaned.split(/\s+as\s+/)[0] ?? "").trim();
				if (original) {
					markNamed(target, original);
				}
			}
		}
		for (const match of code.matchAll(namespaceImport)) {
			markLoose(resolveModule(file, match[1] ?? ""), file);
		}
		for (const match of code.matchAll(starExport)) {
			const target = resolveModule(file, match[1] ?? "");
			if (target !== null && target !== file && prodSet.has(target)) {
				starReexports.add(target);
			}
		}
		for (const match of code.matchAll(dynamicImport)) {
			markLoose(resolveModule(file, match[1] ?? ""), file);
		}
		for (const match of code.matchAll(workerLoader)) {
			if (match[1]) {
				markLoose(resolve(ROOT, "worker", "src", match[1]), file);
			}
		}
		for (const match of code.matchAll(workerFileUrl)) {
			if (match[1]) {
				markLoose(resolve(ROOT, "worker", "src", match[1]), file);
			}
		}
	}

	const entrypoints = runtimeEntrypoints();
	const unused: string[] = [];

	for (const file of prodFiles) {
		if (entrypoints.has(file) || starReexports.has(file)) {
			continue;
		}
		const code = codeByFile.get(file) ?? "";
		const named = namedImports.get(file);
		const loose = looseImporters.get(file);
		for (const symbol of namedExportsOf(code)) {
			if (named?.has(symbol)) {
				continue;
			}
			let used = false;
			if (loose) {
				const pattern = new RegExp(`\\b${symbol}\\b`);
				for (const importer of loose) {
					if (pattern.test(codeByFile.get(importer) ?? "")) {
						used = true;
						break;
					}
				}
			}
			if (!used) {
				const rel = relative(ROOT, file).split(sep).join("/");
				unused.push(`${rel}:${symbol}`);
			}
		}
	}

	unused.sort();
	assert.deepEqual(unused, []);
});
