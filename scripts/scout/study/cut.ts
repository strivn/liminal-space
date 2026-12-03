export type ModelWord = {
	text: string;
	kind: "name" | "term" | "word";
	meaning: string;
};

export type Cut = { text: string; word: ModelWord | null };

const MAX_CUT_CHARACTERS = 6;
const HAN = /\p{Script=Han}/u;
const ONLY_HAN = /^\p{Script=Han}+$/u;
// Han characters before final …
const CUT_WORD = /\p{Script=Han}+…$/u;

export function splitSentences(text: string): string[] {
	return text
		.split(/(?<=[。！？；][」』”’）)]*)(?![」』”’）)])/u)
		.filter((s) => s !== "");
}

export function withOmitted(
	sentence: string,
	modelWords: ModelWord[],
): { words: ModelWord[]; added: number } {
	const words = modelWords.filter((word) => ONLY_HAN.test(word.text));
	const plain = (text: string): ModelWord[] =>
		(text.match(/\p{Script=Han}+/gu) ?? []).map((run) => ({
			text: run,
			kind: "word",
			meaning: "",
		}));
	const result: ModelWord[] = [];
	let added = 0;
	let cursor = 0;
	for (const word of words) {
		const at = sentence.indexOf(word.text, cursor);
		if (word.text === "" || at < 0) {
			return { words: words, added: 0 };
		}
		const omitted = plain(sentence.slice(cursor, at));
		added += omitted.length;
		result.push(...omitted, word);
		cursor = at + word.text.length;
	}
	const rest = sentence.slice(cursor);
	// Cut-off word before closing …
	if (rest === "…") {
		result.pop();
		return { words: result, added: added };
	}
	const cutWord = rest.match(CUT_WORD)?.[0] ?? "";
	const omitted = plain(rest.slice(0, rest.length - cutWord.length));
	return { words: [...result, ...omitted], added: added + omitted.length };
}

function cutSentence(sentence: string, words: ModelWord[]): Cut[] | string {
	const cuts: Cut[] = [];
	let cursor = 0;
	for (const word of words) {
		const at = sentence.indexOf(word.text, cursor);
		if (word.text === "" || at < 0) {
			return `the word "${word.text}" is not in the sentence after the words before it`;
		}
		if (at > cursor) {
			cuts.push({ text: sentence.slice(cursor, at), word: null });
		}
		cuts.push({ text: word.text, word: word });
		cursor = at + word.text.length;
	}
	if (cursor < sentence.length) {
		cuts.push({ text: sentence.slice(cursor), word: null });
	}
	return cuts;
}

function mergeGaps(cuts: Cut[]): Cut[] {
	const merged: Cut[] = [];
	for (const cut of cuts) {
		const last = merged.at(-1);
		if (last !== undefined && last.word === null && cut.word === null) {
			merged[merged.length - 1] = { text: last.text + cut.text, word: null };
		} else {
			merged.push(cut);
		}
	}
	return merged;
}

export function cutField(
	sentences: string[],
	wordsOfSentence: ModelWord[][],
): Cut[] | string {
	const all: Cut[] = [];
	for (const [index, sentence] of sentences.entries()) {
		const cuts = cutSentence(sentence, wordsOfSentence[index] ?? []);
		if (typeof cuts === "string") {
			return cuts;
		}
		all.push(...cuts);
	}
	const last = all.at(-2);
	if (
		sentences.join("").endsWith("…") &&
		all.at(-1)?.text === "…" &&
		last?.word
	) {
		all.splice(-2, 1, { text: last.text, word: null });
	}
	const cuts = mergeGaps(all);
	for (const [index, cut] of cuts.entries()) {
		if (cut.word !== null || !HAN.test(cut.text)) {
			continue;
		}
		const cutWord = cut.text.match(CUT_WORD)?.[0] ?? "";
		const isCutWord =
			index === cuts.length - 1 &&
			cutWord !== "" &&
			[...cutWord].length <= MAX_CUT_CHARACTERS + 1 &&
			!HAN.test(cut.text.slice(0, cut.text.length - cutWord.length));
		if (!isCutWord) {
			return `the model left Han text "${cut.text.slice(0, 20)}" outside its words`;
		}
	}
	return cuts;
}
