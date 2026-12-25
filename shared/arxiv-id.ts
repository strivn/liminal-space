const NEW_STYLE_ID = /^\d{4}\.\d{4,5}$/;
const OLD_STYLE_ID = /^[a-z]+(-[a-z]+)*(\.[A-Z]{2})?\/\d{7}$/;

// Its group holds the id
export const ARXIV_ADDRESS =
	/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?$/i;

export function normalizeId(id: string): string {
	return id
		.trim()
		.replace(/^arxiv:/i, "")
		.replace(/v\d+$/, "");
}

export function isArxivId(id: string): boolean {
	return NEW_STYLE_ID.test(id) || OLD_STYLE_ID.test(id);
}
