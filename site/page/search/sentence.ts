import type { SearchEntry } from "../../../shared/site-data-shape.ts";
import { venueOf } from "../../../shared/venue.ts";
import { addDays } from "../days.ts";
import type { Thread } from "../types.ts";

export type Sentence = {
	kind: "all" | "paper" | "reading";
	subjects: string[];
	join: "or" | "and";
	venue: string;
	time: string;
	marks: {
		read: "unread" | "abstract" | "paper" | null;
		tags: string[];
		adHoc: boolean;
		commented: boolean;
		highlighted: boolean;
	};
};

type EntryNotes = { commented: boolean; highlighted: boolean };

export type EntryMarks = {
	read: "unread" | "abstract" | "paper";
	tags: string[];
	adHoc: boolean;
} & EntryNotes;

export function startingSentence(today: string): Sentence {
	return {
		kind: "all",
		subjects: [],
		join: "or",
		venue: "",
		time: `m:${today.slice(0, 7)}`,
		marks: {
			read: null,
			tags: [],
			adHoc: false,
			commented: false,
			highlighted: false,
		},
	};
}

// Null marks: the public page
export function matchesSentence(
	entry: SearchEntry,
	sentence: Sentence,
	today: string,
	marks: EntryMarks | null,
): boolean {
	return (
		matchesKind(entry, sentence.kind) &&
		matchesSubjects(entry, sentence) &&
		matchesVenue(entry, sentence.venue) &&
		matchesTime(entry, sentence.time, today) &&
		(marks === null || matchesMarks(entry, sentence.marks, marks))
	);
}

function matchesKind(entry: SearchEntry, kind: Sentence["kind"]): boolean {
	if (kind === "paper") return entry.type === "paper";
	if (kind === "reading") return entry.type !== "paper";
	return true;
}

function matchesSubjects(entry: SearchEntry, sentence: Sentence): boolean {
	if (sentence.subjects.length === 0) return true;
	const hits = sentence.subjects.map((subject) =>
		matchesSubject(entry, subject),
	);
	return sentence.join === "and" ? hits.every(Boolean) : hits.some(Boolean);
}

function matchesSubject(entry: SearchEntry, subject: string): boolean {
	if (subject === "none") return entry.type === "paper" && entry.topic === null;
	const value = subject.slice(2);
	if (subject.startsWith("t:")) return entry.topic?.name === value;
	if (subject.startsWith("f:")) return entry.topic?.field === value;
	if (subject.startsWith("k:")) return entry.keywords.includes(value);
	return false;
}

// "conference" or "conference|track"
function matchesVenue(entry: SearchEntry, venue: string): boolean {
	if (venue === "") return true;
	if (entry.venue === null) return false;
	const written = venueOf(entry.venue);
	const bar = venue.indexOf("|");
	if (bar === -1) return written.conference === venue;
	return (
		written.conference === venue.slice(0, bar) &&
		written.track === venue.slice(bar + 1)
	);
}

function matchesTime(entry: SearchEntry, time: string, today: string): boolean {
	if (time === "today") return entry.date === today;
	if (time === "week")
		return entry.date >= addDays(today, -6) && entry.date <= today;
	if (time.startsWith("m:")) return entry.date.startsWith(time.slice(2));
	return time === "any";
}

function matchesMarks(
	entry: SearchEntry,
	wanted: Sentence["marks"],
	marks: EntryMarks,
): boolean {
	if (wanted.read !== null) {
		if (entry.type !== "paper" || marks.read !== wanted.read) return false;
	}
	if (!wanted.tags.every((tag) => marks.tags.includes(tag))) return false;
	if (wanted.commented && !marks.commented) return false;
	if (wanted.highlighted && !marks.highlighted) return false;
	return !wanted.adHoc || marks.adHoc;
}

export function wantsMarks(marks: Sentence["marks"]): boolean {
	return (
		marks.read !== null ||
		marks.tags.length > 0 ||
		marks.commented ||
		marks.highlighted ||
		marks.adHoc
	);
}

export function opensDays(sentence: Sentence): boolean {
	return (
		sentence.time === "any" ||
		sentence.kind !== "all" ||
		sentence.subjects.length > 0 ||
		sentence.venue !== "" ||
		wantsMarks(sentence.marks)
	);
}

export function notesOfThreads(threads: Thread[]): EntryNotes {
	return {
		commented: threads.some((thread) => thread.comments.length > 0),
		highlighted: threads.some((thread) => thread.highlight === true),
	};
}
