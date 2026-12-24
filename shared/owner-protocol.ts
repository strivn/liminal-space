export type OwnerState = {
	read: Record<string, ReadMark>;
	tags: Record<string, Tags>;
	comments: Record<string, SiteThread[]>;
	feedback: Record<string, FeedbackMark>;
	takeaways: Record<string, Takeaway[]>;
	standouts: Record<string, Standout>;
};
export type ReadMark = { depth: Depth; date: string };
export type Depth = "abstract" | "paper" | "read";
const DEPTHS: Depth[] = ["abstract", "paper", "read"];
export type TagName = "toRead" | "learnFirst";
export type Tags = { toRead?: true; learnFirst?: true };
export type Feedback = "dislike" | "ok" | "like";
export type FeedbackMark = { mark: Feedback; date: string };
export type Takeaway = {
	id: string;
	text: string;
	question: string | null;
	created: string;
	edited: string | null;
	source: TakeawaySource;
};
export type TakeawaySource = "claude.ai" | "ChatGPT" | "page";
type Thread = {
	id: string;
	field: "title" | "abstract" | null;
	passage: string | null;
	occurrence: number | null;
	comments: PageComment[];
};
export type SiteThread = Omit<Thread, "comments"> & {
	highlight: boolean;
	answering?: true;
	comments: Comment[];
};
export type Comment = {
	id: string;
	text: string;
	created: string;
	edited: string | null;
	author: CommentAuthor;
};
export type PageComment = Omit<Comment, "author">;

export type EntryNotes = {
	read: ReadMark | null;
	tags: Tags | null;
	feedback: FeedbackMark | null;
	selected: { date: string; note: string } | null;
	threads: SiteThread[];
	takeaways: Takeaway[];
};

export type ReadChange = {
	id: string;
	depth: Depth | null;
	date: string;
};
export type TagsChange = {
	id: string;
	tag: TagName;
	on: boolean;
};
export type FeedbackChoice = Exclude<Feedback, "ok">;
export type FeedbackChange = {
	id: string;
	mark: FeedbackChoice | null;
	date: string;
};
export type Standout = { date: string | null; note: string };
export type StandoutChange =
	{ id: string; marked: boolean; date: string } | { id: string; note: string };
export type PushSubscriptionChange = {
	endpoint: string;
	keys: { p256dh: string; auth: string };
};
export type PushRemoval = { endpoint: string };
export type PushKeyAnswer = { publicKey: string };

export type TakeawayChange =
	{ entryId: string; save: PageTakeaway } | { entryId: string; delete: string };
export type PageTakeaway = Omit<Takeaway, "source">;
export type CommentsChange = {
	entryId: string;
	thread: ThreadPlace;
	save: PageComment[];
	delete: string[];
	highlight?: boolean;
};
export type ThreadPlace = {
	id: string;
	field: "title" | "abstract" | null;
	passage: string | null;
	occurrence: number | null;
};
export type CommentAuthor = "owner" | "claude";

export type AskRefusal = "notSetUp" | "budget" | "failed";

export const ASK_MESSAGES: Record<
	AskRefusal | "answering" | "broke" | "signedOut",
	string
> = {
	answering: "Claude is answering…",
	broke: "The connection broke.",
	notSetUp: "Claude isn't set up on this site.",
	budget: "Claude's budget for this month is used up.",
	failed: "Claude couldn't answer.",
	signedOut: "Not asked: your sign-in ended",
};

export function mentionsClaude(text: string): boolean {
	return CLAUDE_MENTION.test(text);
}

export const CLAUDE_MENTION = /(?<![\p{L}\p{N}_])@claude(?![\p{L}\p{N}_])/iu;

export function isDepth(value: unknown): value is Depth {
	return DEPTHS.some((depth) => depth === value);
}

export const MAX_ID_LENGTH = 2000;
export const OWNER_TEXT_CHARS = 10000;
export const MAX_OWNER_BODY_BYTES = 1_000_000;

// The comment awaiting Claude
export function openQuestion<T extends { author?: unknown; text?: unknown }>(
	comments: readonly T[],
): T | null {
	for (const comment of comments.toReversed()) {
		if (comment.author === "claude") return null;
		if (mentionsClaude(String(comment.text))) return comment;
	}
	return null;
}
