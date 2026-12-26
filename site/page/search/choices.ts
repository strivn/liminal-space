import type { SearchEntry } from "../../../shared/site-data-shape.ts";
import { venueOf } from "../../../shared/venue.ts";
import { entryWord, utcDay } from "../days.ts";
import { el } from "../dom.ts";
import { type IconName, iconSvg } from "../icons.ts";
import type { Sentence } from "./sentence.ts";

export type Blank = "kind" | "subject" | "venue" | "time" | "read";

export type PanelContext = {
	sentence: Sentence;
	entries: readonly SearchEntry[];
	today: string;
	typed: string;
	count: (change: Partial<Sentence>) => number;
	pick: (change: Partial<Sentence>, closes: boolean) => void;
	type: (text: string) => void;
	done: () => void;
};

const BIG_TOPIC = 5;
const KEYWORDS_LISTED = 14;
const KEYWORDS_FOUND = 24;

export const KIND_WORDS: Record<Sentence["kind"], string> = {
	all: "everything",
	paper: "papers",
	reading: "news and articles",
};

type ReadChoice = NonNullable<Sentence["marks"]["read"]>;
export const READS: Record<ReadChoice, { word: string; icon: IconName }> = {
	unread: { word: "unread", icon: "mail" },
	abstract: { word: "abstract read", icon: "letter-text" },
	paper: { word: "paper read", icon: "newspaper" },
};

const TAGS: { name: string; icon: IconName }[] = [
	{ name: "To read", icon: "library" },
	{ name: "Learn first", icon: "lightbulb" },
];

export function subjectLabel(subject: string): string {
	if (subject === "none") return "no topic yet";
	if (subject.startsWith("f:")) return `anything in ${subject.slice(2)}`;
	return subject.slice(2);
}

function monthsOf(entries: readonly SearchEntry[], today: string) {
	const months = new Set(entries.map((entry) => entry.date.slice(0, 7)));
	months.add(today.slice(0, 7));
	return [...months].sort().reverse();
}

export function timeWord(time: string, today: string): string {
	if (time === "today") return "newest day";
	if (time === "week") return "in the last week";
	if (time === "any") return "any time";
	const month = time.slice(2);
	if (month === today.slice(0, 7)) return "this month";
	const sameYear = month.slice(0, 4) === today.slice(0, 4);
	const name = new Intl.DateTimeFormat("en-GB", {
		month: "long",
		year: sameYear ? undefined : "numeric",
		timeZone: "UTC",
	}).format(utcDay(`${month}-01`));
	return `in ${name}`;
}

let wordCount = 0;

type Choice = {
	key: string;
	label: string;
	pressed: boolean;
	change: Partial<Sentence>;
	icon?: IconName;
	quiet?: boolean;
	// A radio, else a toggle
	single?: boolean;
	// Accessible name override
	name?: string;
	// Always pickable
	always?: boolean;
	// Picking it closes the panel
	closes?: boolean;
	// Counted instead of the change
	counted?: Partial<Sentence>;
};

// How each choice updates its count
const recounts = new WeakMap<Element, () => void>();

export function recountChoices(panel: HTMLElement): void {
	for (const choice of panel.querySelectorAll("[data-key]"))
		recounts.get(choice)?.();
}

function word(ctx: PanelContext, choice: Choice) {
	const { label, pressed } = choice;
	const id = `search-count-${++wordCount}`;
	const cut = label.lastIndexOf(" ");
	const number = new Text();
	const spoken = new Text();
	const button = el(
		"button",
		{
			type: "button",
			class: choice.quiet ? "search__word search__word--quiet" : "search__word",
			"data-key": choice.key,
			"aria-label": choice.name ?? label,
			"aria-describedby": id,
		},
		choice.icon === undefined ? null : iconSvg(choice.icon),
		label.slice(0, cut + 1),
		el(
			"span",
			{ class: "search__nowrap" },
			label.slice(cut + 1),
			el("sup", { "aria-hidden": "true" }, number),
		),
		el("span", { id: id, class: "visually-hidden" }, spoken),
	);
	if (choice.single) {
		button.setAttribute("role", "radio");
		button.setAttribute("aria-checked", String(pressed));
		button.tabIndex = pressed ? 0 : -1;
	} else {
		button.setAttribute("aria-pressed", String(pressed));
	}
	const recount = () => {
		const found = ctx.count(choice.counted ?? choice.change);
		number.data = String(found);
		spoken.data = `${found} ${entryWord(found)}`;
		button.disabled = found === 0 && !pressed && !choice.always;
	};
	recount();
	recounts.set(button, recount);
	button.addEventListener("click", () =>
		ctx.pick(choice.change, choice.closes === true),
	);
	return button;
}

function radioGroup(name: string, ...children: (Node | null)[]) {
	const group = el(
		"div",
		{ class: "search__words", role: "radiogroup", "aria-label": name },
		...children,
	);
	group.addEventListener("keydown", (event) => {
		const steps: Record<string, number> = {
			ArrowDown: 1,
			ArrowRight: 1,
			ArrowUp: -1,
			ArrowLeft: -1,
		};
		const step = steps[event.key];
		if (step === undefined) return;
		const radios = [
			...group.querySelectorAll<HTMLButtonElement>(
				'[role="radio"]:not(:disabled)',
			),
		];
		const at = radios.indexOf(document.activeElement as HTMLButtonElement);
		const next = radios[(at + step + radios.length) % radios.length];
		if (at === -1 || next === undefined) return;
		event.preventDefault();
		next.focus();
	});
	return group;
}

function groupLabel(text: string) {
	return el("span", { class: "search__group" }, text);
}

function toggleGroup(name: string, ...words: Node[]) {
	return [
		groupLabel(name),
		el(
			"div",
			{ class: "search__words", role: "group", "aria-label": name },
			...words,
		),
	];
}

export function kindPanel(ctx: PanelContext): Node[] {
	const kinds = ["all", "paper", "reading"] as const;
	const words = kinds.map((kind) =>
		word(ctx, {
			key: `kind:${kind}`,
			label: KIND_WORDS[kind],
			pressed: ctx.sentence.kind === kind,
			change: { kind },
			single: true,
			closes: true,
		}),
	);
	return [radioGroup("Kind", ...words)];
}

export function timePanel(ctx: PanelContext): Node[] {
	const months = monthsOf(ctx.entries, ctx.today).map((month) => `m:${month}`);
	const words = ["today", "week", ...months, "any"].map((time) =>
		word(ctx, {
			key: `time:${time}`,
			label: timeWord(time, ctx.today),
			pressed: ctx.sentence.time === time,
			change: { time },
			single: true,
			closes: true,
			quiet: !time.startsWith("m:"),
		}),
	);
	return [radioGroup("Time", ...words)];
}

export function venuePanel(ctx: PanelContext): Node[] {
	const tracks = new Map<string, Map<string, string>>();
	for (const entry of ctx.entries) {
		if (entry.venue === null) continue;
		const written = venueOf(entry.venue);
		const known = tracks.get(written.conference) ?? new Map<string, string>();
		known.set(written.track, written.label);
		tracks.set(written.conference, known);
	}
	const venueWord = (
		label: string,
		venue: string,
		look: { quiet?: boolean; name?: string } = {},
	) =>
		word(ctx, {
			key: `venue:${venue}`,
			label,
			pressed: ctx.sentence.venue === venue,
			change: { venue },
			single: true,
			closes: true,
			...look,
		});
	const byName = (a: [string, unknown], b: [string, unknown]) =>
		a[0].localeCompare(b[0]);
	const rows = [...tracks].sort(byName).map(([conference, own]) => {
		// Tracks beyond the main one
		const listed = own.size > 1 || !own.has("") ? [...own].sort(byName) : [];
		const trackWords = listed.map(([track, name]) =>
			venueWord(track || "main track", `${conference}|${track}`, { name }),
		);
		return el(
			"span",
			null,
			venueWord(conference, conference),
			trackWords.length > 0 &&
				el("span", { class: "search__tracks" }, ...trackWords),
		);
	});
	return [
		radioGroup(
			"Venue",
			venueWord("any venue", "", { quiet: true }),
			rows.length > 0 ? groupLabel("Conferences") : null,
			...rows,
		),
	];
}

export function readPanel(ctx: PanelContext): Node[] {
	const marks = ctx.sentence.marks;
	const readWord = (
		label: string,
		read: ReadChoice | null,
		look: { quiet?: boolean; icon?: IconName },
	) =>
		word(ctx, {
			key: `read:${read ?? ""}`,
			label,
			pressed: marks.read === read,
			change: { marks: { ...marks, read } },
			single: true,
			...look,
		});
	// Pressed toggles count what shows
	const toggle = (choice: Choice) =>
		word(ctx, { ...choice, counted: choice.pressed ? {} : choice.change });
	const reads = ["unread", "abstract", "paper"] as const;
	return [
		groupLabel("Read"),
		radioGroup(
			"Read",
			readWord("read or not", null, { quiet: true }),
			...reads.map((read) =>
				readWord(READS[read].word, read, { icon: READS[read].icon }),
			),
		),
		...toggleGroup(
			"Tagged",
			...TAGS.map(({ name, icon }) => {
				const pressed = marks.tags.includes(name);
				const tags = pressed
					? marks.tags.filter((other) => other !== name)
					: [...marks.tags, name];
				return toggle({
					key: `tag:${name}`,
					label: name,
					pressed,
					change: { marks: { ...marks, tags } },
					icon,
				});
			}),
		),
		...toggleGroup(
			"Notes",
			toggle({
				key: "note:commented",
				label: "commented",
				pressed: marks.commented,
				change: { marks: { ...marks, commented: !marks.commented } },
				icon: "message-square-plus",
			}),
			toggle({
				key: "note:highlighted",
				label: "highlighted",
				pressed: marks.highlighted,
				change: { marks: { ...marks, highlighted: !marks.highlighted } },
				icon: "highlighter",
			}),
		),
		...toggleGroup(
			"Added",
			toggle({
				key: "adhoc",
				label: "ad hoc",
				pressed: marks.adHoc,
				change: { marks: { ...marks, adHoc: !marks.adHoc } },
				icon: "square-kanban-plus",
				always: true,
			}),
		),
	];
}

function tally(names: Iterable<string>): [string, number][] {
	const counts = new Map<string, number>();
	for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function subjectPanel(ctx: PanelContext): {
	nodes: Node[];
	drawWords: () => void;
} {
	const list = el("div", { class: "search__words search__words--subjects" });
	const subjects = ctx.sentence.subjects;
	const classified = ctx.entries.flatMap((entry) => entry.topic ?? []);
	const counted = tally(classified.map((topic) => topic.name));
	const topics = counted.map(([name]) => name);
	const small = counted
		.filter(([, count]) => count < BIG_TOPIC)
		.map(([name]) => name);
	const fieldOf = new Map(classified.map(({ name, field }) => [name, field]));
	const fields = tally(classified.map((topic) => topic.field)).map(
		([field]) => field,
	);
	const keywords = tally(ctx.entries.flatMap((entry) => entry.keywords)).map(
		([name]) => name,
	);

	function subjectWord(key: string) {
		const pressed = subjects.includes(key);
		const next = pressed
			? subjects.filter((other) => other !== key)
			: [...subjects, key];
		return word(ctx, {
			key: `subject:${key}`,
			label: subjectLabel(key),
			pressed,
			change: { subjects: next },
			quiet: key === "none" || key.startsWith("f:"),
		});
	}
	const wordsFor = (kind: "t" | "f" | "k", names: string[]) =>
		names.map((name) => subjectWord(`${kind}:${name}`));

	const input = el("input", {
		type: "search",
		class: "search__box",
		"aria-label": "Find a topic or keyword",
		enterkeyhint: "done",
		autocomplete: "off",
		spellcheck: "false",
	});
	input.value = ctx.typed;
	input.addEventListener("input", () => ctx.type(input.value.trim()));
	input.addEventListener("keydown", (event) => {
		if (event.key !== "Enter") return;
		const typed = ctx.typed.toLowerCase();
		const topic = topics.find((name) => name.toLowerCase().startsWith(typed));
		const keyword = keywords.find((name) => name.toLowerCase() === typed);
		let found: string | null = null;
		if (typed !== "" && topic !== undefined) found = `t:${topic}`;
		else if (typed !== "" && keyword !== undefined) found = `k:${keyword}`;
		if (found !== null && !subjects.includes(found)) {
			ctx.pick({ subjects: [...subjects, found] }, false);
		}
		ctx.done();
	});

	// A label, then its words
	const group = (label: string, words: Node[]) =>
		words.length > 0 ? [groupLabel(label), ...words] : [];

	function foundWords(typed: string): Node[] {
		const has = (name: string) => name.toLowerCase().includes(typed);
		const found = [
			...group("Topics (OpenAlex)", [
				...wordsFor("t", topics.filter(has)),
				...wordsFor("f", fields.filter(has)),
			]),
			...group(
				"Keywords (OpenAlex)",
				wordsFor("k", keywords.filter(has).slice(0, KEYWORDS_FOUND)),
			),
		];
		if (found.length > 0) return found;
		return [el("p", { class: "search__none" }, "No topic or keyword matches.")];
	}

	function moreTopics() {
		const tail = el(
			"details",
			{ class: "search__tail" },
			el("summary", null, `More topics (${small.length})`),
			el(
				"div",
				{ class: "search__words" },
				...fields.flatMap((field) => [
					subjectWord(`f:${field}`),
					...wordsFor(
						"t",
						small.filter((name) => fieldOf.get(name) === field),
					),
				]),
			),
		);
		tail.open = small.some((name) => subjects.includes(`t:${name}`));
		return tail;
	}

	function listedWords(): Node[] {
		const big = counted
			.filter(([, count]) => count >= BIG_TOPIC)
			.map(([name]) => name);
		const waiting = ctx.entries.some(
			(entry) => entry.type === "paper" && entry.topic === null,
		);
		return [
			word(ctx, {
				key: "subject:",
				label: "any subject",
				pressed: subjects.length === 0,
				change: { subjects: [] },
				quiet: true,
			}),
			...(topics.length > 0 ? [groupLabel("Topics (OpenAlex)")] : []),
			...wordsFor("t", big),
			...(small.length > 0 ? [moreTopics()] : []),
			...group(
				"Picked keywords",
				subjects.filter((key) => key.startsWith("k:")).map(subjectWord),
			),
			...group(
				"Keywords (OpenAlex)",
				wordsFor("k", keywords.slice(0, KEYWORDS_LISTED)),
			),
			...(topics.length > 0 && waiting
				? [groupLabel("Not in OpenAlex yet"), subjectWord("none")]
				: []),
		];
	}

	function drawWords() {
		const typed = ctx.typed.toLowerCase();
		list.replaceChildren(...(typed === "" ? listedWords() : foundWords(typed)));
	}
	drawWords();

	const nodes: Node[] = [input, list];
	if (subjects.length > 1) {
		const join = (which: Sentence["join"], text: string) =>
			el(
				"button",
				{
					type: "button",
					"aria-pressed": String(ctx.sentence.join === which),
					click: () => ctx.pick({ join: which }, false),
				},
				text,
			);
		nodes.push(
			el(
				"p",
				{ class: "search__join", role: "group", "aria-label": "Entries about" },
				"Entries about ",
				join("or", "any"),
				" / ",
				join("and", "all"),
			),
		);
	}
	return { nodes: nodes, drawWords: drawWords };
}
