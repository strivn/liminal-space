const TITLE_LABEL =
	/^\s*(?:position|perspective|vision|opinion|short paper|extended abstract)\s*:\s*/i;
const TITLE_MATCH = 0.9;
const QUERY_STOP_WORDS = [
	"about",
	"from",
	"into",
	"over",
	"that",
	"their",
	"this",
	"what",
	"when",
	"which",
	"with",
];

export function splitParts(text: string, separator: string): string[] {
	return text
		.split(separator)
		.map((part) => part.trim())
		.filter((part) => part !== "");
}

function words(text: string) {
	const spaced = text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
	if (spaced === "") {
		return [];
	}
	return spaced.split(" ");
}

const endings = [
	"ability",
	"ities",
	"ions",
	"ion",
	"ives",
	"ive",
	"able",
	"ings",
	"ing",
	"ity",
	"ics",
	"ic",
	"als",
	"al",
	"ies",
	"ed",
	"es",
	"cy",
	"ly",
	"s",
];
export function stemOf(word: string): string {
	let stem = word;
	const singularS =
		word.endsWith("ss") ||
		word.endsWith("us") ||
		word.endsWith("is") ||
		word.endsWith("ias");
	for (const ending of endings) {
		if (ending === "s" && singularS) {
			break;
		}
		if (word.endsWith(ending)) {
			stem = word.slice(0, -ending.length);
			break;
		}
	}
	// agency stems to agent
	if (word.endsWith("ncy")) {
		stem = `${stem}t`;
	}
	if (stem.endsWith("e")) {
		stem = stem.slice(0, -1);
	}
	if (stem.length < 3) {
		return word;
	}
	return stem;
}

function sameWord(
	phraseWord: string | undefined,
	titleWord: string | undefined,
) {
	if (phraseWord === undefined || titleWord === undefined) {
		return false;
	}
	return stemOf(phraseWord) === stemOf(titleWord);
}

function wordsInOrder(phraseWords: string[], titleWords: string[]) {
	for (
		let start = 0;
		start + phraseWords.length <= titleWords.length;
		start++
	) {
		let all = true;
		for (let i = 0; i < phraseWords.length; i++) {
			if (!sameWord(phraseWords[i], titleWords[start + i])) {
				all = false;
				break;
			}
		}
		if (all) {
			return true;
		}
	}
	return false;
}

export function phraseMatches(phrase: string, title: string): boolean {
	const titleWords = words(title);
	const parts = splitParts(phrase, "&");
	if (parts.length === 0) {
		return false;
	}
	for (const part of parts) {
		const phraseWords = words(part);
		if (phraseWords.length === 0 || !wordsInOrder(phraseWords, titleWords)) {
			return false;
		}
	}
	return true;
}

function withoutTrailingParenthetical(title: string) {
	return title.replace(/\s*\([^()]*\)\s*$/, "");
}

export function normaliseTitle(title: string): string {
	const text = withoutTrailingParenthetical(title.normalize("NFKC"));
	return text
		.toLowerCase()
		.replace(/[^\p{L}\p{N} ]+/gu, " ")
		.replace(/ +/g, " ")
		.trim();
}

export function wordSetsMatch(a: Set<string>, b: Set<string>): boolean {
	if (a.size === 0 || b.size === 0) {
		return false;
	}
	const [small, big] = a.size <= b.size ? [a, b] : [b, a];
	let shared = 0;
	for (const word of small) {
		if (big.has(word)) {
			shared += 1;
		}
	}
	return (2 * shared) / (a.size + b.size) >= TITLE_MATCH;
}

// Words a match can lack
export function mostMissingWords(size: number): number {
	const share = (2 - 2 * TITLE_MATCH) / (2 - TITLE_MATCH);
	return Math.floor(share * size + 1e-9);
}

export function titlesMatch(listed: string, other: string): boolean {
	return wordSetsMatch(matchWords(listed), matchWords(other));
}

export function matchWords(title: string): Set<string> {
	const text = title
		.normalize("NFKC")
		.replace(/[$_{}\\^]/g, "")
		.replace(TITLE_LABEL, "");
	return new Set(
		normaliseTitle(text)
			.split(" ")
			.filter((word) => word !== ""),
	);
}

export function wordsQuery(title: string): string {
	const words = [...matchWords(title)].filter(
		(word) => /^\p{L}{4,}$/u.test(word) && !QUERY_STOP_WORDS.includes(word),
	);
	words.sort((a, b) => b.length - a.length);
	return words
		.slice(0, 4)
		.map((word) => `ti:${word}`)
		.join(" AND ");
}

export function titleSearchText(title: string): string {
	const text = withoutTrailingParenthetical(title.normalize("NFKC"));
	return text
		.replace(/[^\p{L}\p{N} ]+/gu, " ")
		.replace(/ +/g, " ")
		.trim();
}
