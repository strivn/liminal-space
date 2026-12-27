export function jsonErrorPosition(error: unknown) {
	if (!(error instanceof Error)) {
		return null;
	}
	const match = error.message.match(
		/at position (\d+) \(line (\d+) column (\d+)\)$/,
	);
	if (match === null) {
		return null;
	}
	return {
		offset: Number(match[1]),
		line: Number(match[2]),
		column: Number(match[3]),
	};
}

function parseLine(line: string): unknown {
	const match = line.match(/^digest\(([\s\S]*)\);?\s*$/);
	if (match === null || match[1] === undefined) {
		throw new Error("doesn't load");
	}
	try {
		return JSON.parse(match[1]);
	} catch (error) {
		const position = jsonErrorPosition(error);
		if (position === null) {
			throw new Error("doesn't load");
		}
		// Skip the "digest(" prefix
		throw new Error(`doesn't load (at column ${position.offset + 8})`);
	}
}

export class UnloadedLine extends Error {
	line: number;
	problem: string;
	constructor(line: number, problem: string) {
		super(`line ${line} ${problem}`);
		this.line = line;
		this.problem = problem;
	}
}

export type DigestLine =
	| { number: number; digest: unknown; problem?: never }
	| { number: number; problem: string; digest?: never };

export function readLines(text: string) {
	const lines = text.split("\n");
	const result: DigestLine[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line === undefined || line.trim() === "") {
			continue;
		}
		try {
			result.push({ number: i + 1, digest: parseLine(line) });
		} catch (error) {
			if (!(error instanceof Error)) {
				throw error;
			}
			result.push({ number: i + 1, problem: error.message });
		}
	}
	return result;
}
