const USABLE_DESCRIPTION_WORDS = 8;
const WORD_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "word" });

export function isUsableDescription(text: string): boolean {
	const withoutUrls = text.replace(/https?:\/\/\S+/g, " ");
	let words = 0;
	for (const part of WORD_SEGMENTER.segment(withoutUrls)) {
		if (part.isWordLike) {
			words += 1;
			if (words >= USABLE_DESCRIPTION_WORDS) {
				return true;
			}
		}
	}
	return false;
}
