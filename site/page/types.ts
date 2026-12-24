import type {
	CommentAuthor,
	Depth,
	FeedbackMark,
	Standout,
	TagName,
	Takeaway,
} from "../../shared/owner-protocol.ts";

export type Entry = {
	id: string;
	type: string;
	title: string;
	published?: string;
	authors?: string[];
	links?: unknown[];
	url?: unknown;
	source?: unknown;
	abstract?: unknown;
	description?: unknown;
	pick?: unknown;
	venue?: unknown;
	venue_source?: unknown;
	journal_ref?: unknown;
	comment?: unknown;
	figure?: unknown;
	camera_ready?: unknown;
	camera_ready_pdf?: unknown;
	preprint?: unknown;
	ad_hoc?: unknown;
	openalex?: unknown;
};

export type Day = { date: string; entries: Entry[] };

export type Skipped = { id: string; reason: string; count: number };

export type ContentsGroup = { label: string; entries: Entry[] };

type ReadMark = { depth: Depth; date: unknown };
export type ReadState = Record<string, ReadMark>;
export type ReadCounts = {
	items: number;
	total: number;
	read: number;
	abstracts: number;
	papers: number;
};

export type Tags = Record<string, Partial<Record<TagName, true>>>;

export type HeatLevel = "no-digest" | "none" | "some" | "most" | "all";

export type AllComments = Record<string, unknown>;
export type SavedComment = {
	id: string;
	text: string;
	created: string;
	edited: string | null;
	author?: CommentAuthor;
};
export type PassageAnchor = {
	field: "title" | "abstract";
	passage: string;
	occurrence: number;
};
export type WholeAnchor = {
	field?: null | undefined;
	passage?: unknown;
	occurrence?: unknown;
};
export type Thread = {
	id: string;
	highlight?: boolean;
	answering?: boolean;
	comments: SavedComment[];
} & (PassageAnchor | WholeAnchor);
export type StoredThread = Record<string, unknown> & { comments: unknown[] };

export type FeedbackMarks = Record<string, FeedbackMark>;

export type AllTakeaways = Record<string, Takeaway[]>;

export type Standouts = Record<string, Standout>;

export type OwnerData = {
	read: ReadState;
	tags: Tags;
	comments: AllComments;
	feedback: FeedbackMarks;
	takeaways: AllTakeaways;
	standouts: Standouts;
};
