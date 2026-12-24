export type SiteIndex = {
	days: IndexDay[];
	months: Record<string, string>;
};
export type IndexDay = {
	date: string;
	month: string;
	entries: IndexEntry[];
};
export type IndexEntry = { id: string; type: string; study?: string };
export const STUDY_WORDS_PATH = /^study\/words\/[0-9a-f]{16}\.json$/;

export type MonthLine = { date: string; entries: unknown[] };

// Days drawn before the month
export const FIRST_DAYS = 3;
export type NewestFile = { lines: MonthLine[] };

export type SearchFile = { entries: SearchEntry[] };
export type SearchEntry = {
	id: string;
	date: string;
	type: string;
	topic: { name: string; field: string } | null;
	keywords: string[];
	venue: string | null;
};

export type SelectedFile = { papers: SelectedPaper[] };
export type SelectedPaper = { entry: unknown; date: string; note: string };

export const SEARCH_PATH = "data/search.json";
export const SELECTED_PATH = "data/selected.json";
export const INDEX_PATH = "data/index.json";
export const NEWEST_PATH = "data/newest.json";
export const MONTHS_FOLDER = "data/months";
export const STUDY_FOLDER = "study";
export const STUDY_CHARS_FOLDER = `${STUDY_FOLDER}/chars`;

export type CharFile = {
	character: string;
	drawing: CharDrawing | null;
	dictionary: CharDictionaryRow | null;
	parts: CharPart[];
};
export type CharDrawing = {
	strokes: string[];
	medians: number[][][];
	radStrokes?: number[];
};
export type CharDictionaryRow = {
	character: string;
	definition?: string;
	pinyin: string[];
	decomposition: string;
	radical: string;
	etymology?: {
		type: "ideographic" | "pictographic" | "pictophonetic";
		hint?: string;
		phonetic?: string;
		semantic?: string;
	};
	matches: (number[] | null)[];
};
export type CharPart = {
	character: string;
	pinyin?: string[];
	definition?: string;
	role?: "semantic" | "phonetic";
};

export function charFilePath(character: string): string {
	const codePoint = character.codePointAt(0);
	if (codePoint === undefined) {
		throw new Error("a character file needs a character");
	}
	return `${STUDY_CHARS_FOLDER}/${codePoint.toString(16)}.json`;
}
