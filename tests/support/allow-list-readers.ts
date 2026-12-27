import fs from "node:fs";
import path from "node:path";
import { isJsonObject } from "../../shared/narrow.ts";

const ROOT = path.join(import.meta.dirname, "..", "..");

const FILL_DATE = "2026-10-10";

function isACommand(code: string): boolean {
	const runsAScript =
		code.startsWith("node scripts/") || code.startsWith("scripts/");
	const namesAFamily = /^(node )?scripts\/\S+ \.\.\.$/.test(code);
	return runsAScript && !namesAFamily;
}

export function commandLinesIn(lines: string[]): string[] {
	const commands: string[] = [];
	for (const text of lines) {
		for (const match of text.matchAll(/`([^`]+)`/g)) {
			const code = match[1];
			if (code !== undefined && isACommand(code)) {
				commands.push(code);
			}
		}
		const indented = text.match(/^ {4,}(\S.*)$/);
		if (indented !== null && indented[1] !== undefined) {
			const code = indented[1].trim();
			if (isACommand(code)) {
				commands.push(code);
			}
		}
	}
	return commands;
}

export function filledIn(
	command: string,
	digestsFile: string,
	scratch: string,
): string {
	let filled = command
		.replace(/--date D(?= |$)/g, `--date ${FILL_DATE}`)
		.replaceAll("<date>", FILL_DATE)
		.replaceAll("<digests file>", digestsFile)
		.replaceAll("<id>", "2507.11473")
		.replaceAll("<your scratchpad directory>", scratch)
		.replaceAll("<scratchpad>", scratch)
		.replaceAll("<Conference> <year>", "ACL 2026")
		.replaceAll("<url>", "https://example.com/news/1")
		.replaceAll("<doi>", "10.1038/s41586-026-00001-1")
		.replaceAll("<n>", "1")
		.replaceAll("<summary>", "The brain'\\''s map of time.")
		.replace(/<[^<>]*URL[^<>]*>/g, "https://example.com/source");
	if (filled.endsWith(" ...")) {
		filled = filled.slice(0, -" ...".length);
	}
	if (/<[^<>]*>|(^| )D( |$)/.test(filled)) {
		throw new Error(`a placeholder is left in ${command}: ${filled}`);
	}
	return filled;
}

export function bashAllowRules(): string[] {
	const settings: unknown = JSON.parse(
		fs.readFileSync(path.join(ROOT, ".claude", "settings.json"), "utf8"),
	);
	if (!isJsonObject(settings) || !isJsonObject(settings.permissions)) {
		throw new Error(".claude/settings.json has no permissions object");
	}
	const allow = settings.permissions.allow;
	if (!Array.isArray(allow)) {
		throw new Error(".claude/settings.json has no permissions.allow list");
	}
	const listed: unknown[] = allow;
	const rules: string[] = [];
	for (const rule of listed) {
		if (
			typeof rule === "string" &&
			rule.startsWith("Bash(") &&
			rule.endsWith(")")
		) {
			rules.push(rule.slice("Bash(".length, -1));
		}
	}
	return rules;
}

export function ruleMatches(rule: string, command: string): boolean {
	const wildcards = rule.split("*").length - 1;
	if (wildcards === 0) {
		return rule === command;
	}
	let base: string | null = null;
	if (wildcards === 1 && rule.endsWith(" *")) {
		base = rule.slice(0, -" *".length);
	}
	if (wildcards === 1 && rule.endsWith(":*")) {
		base = rule.slice(0, -":*".length);
	}
	if (base === null) {
		throw new Error(
			`the rule Bash(${rule}) has a wildcard shape this test doesn't read`,
		);
	}
	return command === base || command.startsWith(`${base} `);
}
