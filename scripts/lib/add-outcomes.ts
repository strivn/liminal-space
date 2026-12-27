// What became of each addition
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { AddItemResult } from "../../shared/connector-protocol.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import { type Fail, failer } from "./cli.ts";

type AddOutcome = Omit<AddItemResult, "id"> & {
	// Null: every id left unanswered
	id: string | null;
};

// add-requests.ts names the file
export const OUTCOMES_FILE_NAME = "ADD_OUTCOMES_FILE";

function writeOutcomes(outcomes: AddOutcome[]) {
	const file = process.env[OUTCOMES_FILE_NAME];
	if (file) {
		const lines = outcomes.map((outcome) => `${JSON.stringify(outcome)}\n`);
		appendFileSync(file, lines.join(""));
	}
}

export function reportAdded(ids: string[]): void {
	writeOutcomes(ids.map((id) => ({ id: id, outcome: "added" })));
}

export function reportAlreadyThere(ids: string[]): void {
	writeOutcomes(ids.map((id) => ({ id: id, outcome: "already there" })));
}

export function reportFailed(ids: string[], reason: string): void {
	writeOutcomes(
		ids.map((id) => ({ id: id, outcome: "failed", reason: reason })),
	);
}

// Reports why the script stopped
export function reportingFailer(script: string): Fail {
	const fail = failer(script);
	return (message) => {
		writeOutcomes([{ id: null, outcome: "failed", reason: message }]);
		return fail(message);
	};
}

// Null for an unusable line
function outcomeOf(line: string): AddOutcome | null {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return null;
	}
	if (!isJsonObject(value)) {
		return null;
	}
	const { id, outcome, reason } = value;
	if (id !== null && typeof id !== "string") {
		return null;
	}
	if (outcome === "failed" && typeof reason === "string") {
		return { id: id, outcome: outcome, reason: reason };
	}
	if (id !== null && (outcome === "added" || outcome === "already there")) {
		return { id: id, outcome: outcome };
	}
	return null;
}

export function readOutcomes(file: string): AddOutcome[] {
	if (!existsSync(file)) {
		return [];
	}
	return readFileSync(file, "utf8")
		.split("\n")
		.map(outcomeOf)
		.filter((outcome) => outcome !== null);
}
