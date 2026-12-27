import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function workflowText(file: string): string {
	return readFileSync(
		new URL(`../../.github/workflows/${file}`, import.meta.url),
		"utf8",
	);
}

export function jobOf(workflow: string, name: string): string {
	const from = workflow.indexOf(`\n  ${name}:\n`);
	assert.ok(from > -1, `missing job: ${name}`);
	const length = workflow.slice(from + 1).search(/\n {2}[\w-]+:\n/);
	return workflow.slice(from, length === -1 ? undefined : from + 1 + length);
}

export function stepOf(text: string, name: string): string {
	const header = `      - name: ${name}\n`;
	const from = text.indexOf(header);
	assert.ok(from > -1, `missing step: ${name}`);
	const body = from + header.length;
	// The next step or job
	const length = text.slice(body).search(/\n {6}- |\n {2}[\w-]+:\n/);
	return text.slice(from, length === -1 ? undefined : body + length);
}
