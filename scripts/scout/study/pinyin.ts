import { pinyin } from "pinyin-pro";
import type { Reading } from "./cedict.ts";
import { isCapitalised, toneSyllables } from "./cedict.ts";

export function sentenceReading(sentence: string): string[] {
	return pinyin(sentence, {
		type: "array",
		toneType: "symbol",
		toneSandhi: false,
	});
}

function same(a: string[], b: string[]): boolean {
	return (
		a.length === b.length &&
		a.every((s, i) => s.normalize("NFC") === b[i]?.normalize("NFC"))
	);
}

export function chooseReading(
	readings: Reading[],
	inSentence: string[],
	isName: boolean,
): Reading | null {
	const [first] = readings;
	if (first === undefined || readings.length === 1) {
		return first ?? null;
	}
	const read = inSentence.map((s) => s.toLowerCase());
	const matches = readings.filter((reading) =>
		same(toneSyllables(reading.pinyin), read),
	);
	return (
		matches.find((reading) => isCapitalised(reading) === isName) ??
		matches[0] ??
		first
	);
}
