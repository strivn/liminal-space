export const LAB_HOSTS: string[] = [
	"anthropic.com",
	"openai.com",
	"deepmind.google",
	"deepmindsafetyresearch.medium.com",
	"research.google",
	"ai.meta.com",
	"research.meta.ai",
	"mistral.ai",
	"transformer-circuits.pub",
	"metr.org",
	"redwoodresearch.org",
	"aisi.gov.uk",
];

export const LESSWRONG_HOSTS: string[] = [
	"lesswrong.com",
	"alignmentforum.org",
];

export type GroupLabel = "Papers" | "From the labs" | "LessWrong" | "News";
export const GROUP_LABELS: GroupLabel[] = [
	"Papers",
	"From the labs",
	"LessWrong",
	"News",
];

function isOnSite(host: string, sites: string[]): boolean {
	return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

export type GroupedEntry = { type?: unknown; url?: unknown; ad_hoc?: unknown };

export function entryGroup(entry: GroupedEntry): GroupLabel {
	if (entry.type === "paper") return "Papers";
	const url = String(entry.url || "");
	if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return "News";
	const host = new URL(url).hostname;
	if (isOnSite(host, LAB_HOSTS)) return "From the labs";
	if (isOnSite(host, LESSWRONG_HOSTS)) return "LessWrong";
	return "News";
}

export function contentsGroups<Entry extends GroupedEntry>(
	entries: Entry[],
): { label: GroupLabel; entries: Entry[] }[] {
	const groups = GROUP_LABELS.map((label) => ({
		label,
		entries: [] as Entry[],
	}));
	const adHocFirst = [
		...entries.filter((entry) => entry.ad_hoc === true),
		...entries.filter((entry) => entry.ad_hoc !== true),
	];
	for (const entry of adHocFirst) {
		const label = entryGroup(entry);
		groups.find((group) => group.label === label)?.entries.push(entry);
	}
	return groups.filter((group) => group.entries.length > 0);
}
