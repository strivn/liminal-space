// Draws comments and highlights

import { isJsonObject } from "../../shared/narrow.ts";
import {
	type AskRefusal,
	type CommentsChange,
	mentionsClaude,
	openQuestion,
	type ThreadPlace,
} from "../../shared/owner-protocol.ts";
import { railButton } from "./buttons.ts";
import type { renderClaudeMarkdown } from "./claude-markdown.ts";
import { createAsks } from "./comments/ask.ts";
import { createCards } from "./comments/cards.ts";
import { createEditor } from "./comments/editor.ts";
import {
	fieldText,
	newId,
	unwrapPassages,
	wrapPassage,
} from "./comments/passage.ts";
import { createPlacing } from "./comments/place.ts";
import { createSelection } from "./comments/selection.ts";
import {
	deleteQuestion,
	findPassage,
	findThread,
	mergeThreads,
	removeComment,
	threadList,
	threadPlace,
	usableThreads,
} from "./comments.ts";
import { el, withdraw } from "./dom.ts";
import { type Sender, UNREACHABLE } from "./owner.ts";
import { PHONE_QUERY } from "./phone.ts";
import { createPanel } from "./sheet.ts";
import type {
	AllComments,
	Entry,
	PassageAnchor,
	SavedComment,
	Thread,
	WholeAnchor,
} from "./types.ts";
import { typeset } from "./typeset.ts";

const COMMENT_COLUMN_QUERY = "(min-width: 1386px)";
const TOUCH_QUERY = "(pointer: coarse)";

type WholeDraftAnchor = { field: null; passage: null; occurrence: null };
export type Draft = (
	| ({ kind: "new" } & (PassageAnchor | WholeDraftAnchor))
	| { kind: "reply"; threadId: string }
	| { kind: "edit"; threadId: string; commentId: string }
) & { text: string; focus?: boolean };

type CommentFields = { title: HTMLElement; abstract: HTMLElement | null };
type Card = { node: HTMLElement; anchor: Element };
// attach sets article
export type CommentView = {
	entry: Entry;
	fields: CommentFields;
	article: HTMLElement | null;
	draft: Draft | null;
	cards: Card[];
	addButton: HTMLButtonElement;
	countButton: HTMLButtonElement;
	column: HTMLDivElement;
};
type PlacedCard = {
	thread: Thread | null;
	rank: number;
	start: number;
	missing: boolean;
};
export type CommentBoard = {
	entryView: (entry: Entry, fields: CommentFields) => CommentView;
	attach: (view: CommentView, article: HTMLElement) => void;
	start: () => void;
	placeAll: () => void;
	drawIn: (container: Element) => void;
	replace: (fresh: AllComments) => void;
	holdsUnsaved: () => boolean;
	answering: () => boolean;
	threadsOf: (entryId: string) => Thread[];
	sheet: HTMLDialogElement;
	sheetHandle: HTMLElement;
	dismissSheet: () => void;
	openComments: (entryId: string) => void;
	highlightSelection: () => boolean;
	commentOnSelection: () => boolean;
};
type CommentWarning = { text: string; entryId: string };
type TakenComment = { comment: SavedComment; index: number };
export type Ask =
	| { kind: "answering"; text: string; done: boolean }
	// The site may still answer
	| { kind: "awaiting"; text: string; broke: boolean }
	| { kind: "refused"; refusal: AskRefusal | "signedOut"; text?: string };
export type CommentStore = {
	memory: AllComments;
	warnings: Map<string, CommentWarning>; // by comment id
	asks: Map<string, Ask>; // by thread id
	views: Map<Element, CommentView>; // by article
	unfolded: Set<string>; // by comment id
	openThreads: Set<string>; // by thread id
};

export function focusAfterSave(
	panel: HTMLDialogElement,
	askedClaude: boolean,
): HTMLElement | null {
	if (!askedClaude) return null;
	return panel.querySelector<HTMLElement>(".comment-panel__inner");
}

export function createCommentBoard(
	saved: AllComments,
	sender: Sender,
	notice: (text: string) => void,
	readAgain: () => Promise<boolean>,
): CommentBoard {
	const columnQuery = window.matchMedia(COMMENT_COLUMN_QUERY);
	const phoneQuery = window.matchMedia(PHONE_QUERY);
	const touchQuery = window.matchMedia(TOUCH_QUERY);
	const store: CommentStore = {
		memory: saved,
		warnings: new Map(),
		asks: new Map(),
		views: new Map(),
		unfolded: new Set(),
		openThreads: new Set(),
	};
	let lastDraftView: CommentView | null = null;
	let sending = 0; // unanswered comment saves
	// Changes on their way
	type Outgoing = {
		entryId: string;
		save?: string[];
		delete?: string[];
		addThread?: string;
		dropThread?: string;
	};
	const outgoing = new Set<Outgoing>();

	let panelView: CommentView | null = null;
	let panelThread: string | null = null;
	const panel = createPanel({
		titleId: "comment-panel-title",
		title: "Comments",
		onClose: () => {
			const view = panelView;
			const thread = panelThread;
			panelView = null;
			panelThread = null;
			// Open box keeps its text
			if (view) drawView(view);
			const lost =
				document.activeElement === document.body ||
				panel.dialog.contains(document.activeElement);
			// The redraw replaced the highlight
			if (view && thread !== null && lost)
				view.article
					?.querySelector<HTMLElement>(
						`mark.comment-mark[data-thread="${CSS.escape(thread)}"]`,
					)
					?.focus({ preventScroll: true });
		},
	});
	const panelBody = panel.body;

	const { placeAll, placeSoon } = createPlacing({
		views: () => store.views.values(),
		articleOf: articleOf,
	});
	const { answering, askAbout, askOf, fillAsk, settle, watch } = createAsks({
		store: store,
		drawEntry: drawEntry,
		unsaved: unsaved,
		readAgain: readAgain,
		notice: notice,
		replyBox: replyBox,
	});
	const selection = createSelection({
		store: store,
		touchQuery: touchQuery,
		viewOf: viewOf,
		addHighlight: addHighlight,
		removeHighlight: removeHighlight,
		openDraft: openDraft,
		showThread: showThread,
	});
	const { editor } = createEditor({
		touchQuery: touchQuery,
		phoneQuery: phoneQuery,
		saveDraft: saveDraft,
		closeDraft: closeDraft,
	});
	const { threadCard, keepOrphanedText } = createCards({
		store: store,
		editor: editor,
		openDraft: openDraft,
		deleteComment: deleteComment,
		askOf: askOf,
		fillAsk: fillAsk,
		articleOf: articleOf,
		drawView: drawView,
		replyBox: replyBox,
		retrySave: retrySave,
	});

	function viewOf(node: Element) {
		const article = node.closest("article.entry");
		if (article === null) return undefined;
		return store.views.get(article);
	}

	function articleOf(view: CommentView) {
		if (view.article === null)
			throw new Error(`Comments on ${view.entry.id} have no entry in the page`);
		return view.article;
	}

	function unsaved(commentId: string) {
		const warning = store.warnings.get(commentId);
		return warning !== undefined && warning.text.startsWith("Not saved");
	}

	function anyUnsaved() {
		return [...store.warnings.keys()].some(unsaved);
	}

	function halfWritten(view: CommentView) {
		const draft = view.draft;
		if (draft === null || draft.text.trim() === "") return false;
		if (draft.kind !== "edit") return true;
		const thread = findThread(store.memory, view.entry.id, draft.threadId);
		const edited = thread?.comments.find(
			(each) => isJsonObject(each) && each.id === draft.commentId,
		);
		return !isJsonObject(edited) || edited.text !== draft.text;
	}

	function holdsUnsaved() {
		return (
			sending > 0 || anyUnsaved() || [...store.views.values()].some(halfWritten)
		);
	}

	function retrySave(entryId: string, threadId: string, commentId: string) {
		commitSave(entryId, threadId, commentId, () => {});
		drawEntry(entryId);
	}

	function commitSave(
		entryId: string,
		threadId: string,
		commentId: string,
		change: (all: AllComments) => void,
	) {
		change(store.memory);
		let resent = unsaved(commentId);
		store.warnings.delete(commentId);
		store.openThreads.add(threadId);
		const thread = findThread(store.memory, entryId, threadId);
		// Nothing to send
		if (thread === null) return;

		// A mention asks Claude
		const shown = usableThreads(store.memory[entryId]).find(
			(each) => each.id === threadId,
		);
		const question = shown === undefined ? null : openQuestion(shown.comments);
		const asking = question?.id === commentId;
		const earlier = store.asks.get(threadId);
		if (asking) {
			store.asks.set(threadId, { kind: "answering", text: "", done: false });
		} else if (earlier?.kind === "refused" && question === null) {
			store.asks.delete(threadId);
		}

		// The site sets authors
		const save: unknown[] = [];
		const savedIds: string[] = [];
		for (const comment of thread.comments) {
			if (!isJsonObject(comment) || typeof comment.id !== "string") continue;
			if (comment.id === commentId || unsaved(comment.id)) {
				const { author: _author, ...withoutAuthor } = comment;
				save.push(withoutAuthor);
				savedIds.push(comment.id);
			}
		}
		const body = {
			entryId: entryId,
			thread: threadPlace(thread),
			save: save,
			delete: [],
		};
		sending += 1;
		const onWay: Outgoing = { entryId: entryId, save: savedIds };
		outgoing.add(onWay);
		sender
			.send("comments", entryId, body)
			.then((failure) => {
				sending -= 1;
				outgoing.delete(onWay);
				if (failure === null) {
					// Redraw only after a warning
					let clearedWarning = false;
					for (const id of savedIds) {
						if (store.warnings.delete(id)) clearedWarning = true;
					}
					if (clearedWarning) drawEntry(entryId);
					resent ||= clearedWarning;
					if (resent && !anyUnsaved()) withdraw(`Not saved: ${UNREACHABLE}`);
					if (asking) {
						askAbout(entryId, threadId).catch((error) =>
							console.error("Claude's answer not drawn:", error),
						);
					}
					return;
				}
				if (asking) store.asks.delete(threadId);
				store.warnings.set(commentId, {
					text: `Not saved: ${failure}`,
					entryId: entryId,
				});
				drawEntry(entryId);
				notice(`Not saved: ${failure}`);
			})
			.catch((error) => console.error("A comment change not drawn:", error));
	}

	function commitDelete(entryId: string, thread: Thread, index: number) {
		const comment = thread.comments[index];
		if (comment === undefined)
			throw new Error(`Thread ${thread.id} has no comment ${index}`);
		const commentId = comment.id;
		// Remember places to restore
		const position = threadList(store.memory, entryId).findIndex(
			(stored) => isJsonObject(stored) && stored.id === thread.id,
		);
		const taken: TakenComment[] = [];
		if (index === 0) {
			thread.comments.forEach((each, at) => {
				taken.push({ comment: each, index: at });
			});
		} else {
			taken.push({ comment: comment, index: index });
		}
		const place = threadPlace(thread);
		const threads = removeComment(
			threadList(store.memory, entryId),
			thread.id,
			commentId,
		);
		if (threads.length) store.memory[entryId] = threads;
		else delete store.memory[entryId];
		store.warnings.delete(commentId);

		const body: CommentsChange = {
			entryId: entryId,
			thread: place,
			save: [],
			delete: taken.map((item) => item.comment.id),
		};
		const onWay: Outgoing = { entryId: entryId, delete: body.delete };
		if (index === 0 && findThread(store.memory, entryId, thread.id) === null)
			onWay.dropThread = thread.id;
		outgoing.add(onWay);
		sender
			.send("comments", entryId, body)
			.then((failure) => {
				outgoing.delete(onWay);
				if (failure === null) {
					// Gone comments need no warning
					for (const item of taken) store.warnings.delete(item.comment.id);
					return;
				}
				putBack(entryId, place, position, taken);
				store.warnings.set(commentId, {
					text: `Not deleted: ${failure}`,
					entryId: entryId,
				});
				drawEntry(entryId);
			})
			.catch((error) => console.error("A comment change not drawn:", error));
	}

	function putBack(
		entryId: string,
		place: ThreadPlace,
		position: number,
		taken: TakenComment[],
	) {
		const threads = threadList(store.memory, entryId).slice();
		let at = threads.findIndex(
			(stored) => isJsonObject(stored) && stored.id === place.id,
		);
		// Copy the thread's fields
		const restored: Record<string, unknown> = {
			id: place.id,
			field: place.field,
			passage: place.passage,
			occurrence: place.occurrence,
		};
		let comments: unknown[] = [];
		const current = threads[at];
		if (isJsonObject(current) && Array.isArray(current.comments)) {
			for (const key of Object.keys(current)) {
				restored[key] = current[key];
			}
			comments = current.comments.slice();
		} else {
			at = threads.length;
			if (position >= 0 && position < threads.length) at = position;
			threads.splice(at, 0, restored);
		}
		for (const item of taken) {
			const back = comments.some(
				(each) => isJsonObject(each) && each.id === item.comment.id,
			);
			if (!back) {
				comments.splice(Math.min(item.index, comments.length), 0, item.comment);
			}
		}
		restored.comments = comments;
		threads[at] = restored;
		store.memory[entryId] = threads;
	}

	function addHighlight(view: CommentView, anchor: PassageAnchor) {
		const entryId = view.entry.id;
		const thread = {
			id: newId(),
			field: anchor.field,
			passage: anchor.passage,
			occurrence: anchor.occurrence,
			highlight: true,
			comments: [],
		};
		store.memory[entryId] = threadList(store.memory, entryId).concat([thread]);
		drawView(view);
		const body: CommentsChange = {
			entryId: entryId,
			thread: threadPlace(thread),
			save: [],
			delete: [],
			highlight: true,
		};
		const onWay: Outgoing = { entryId: entryId, addThread: thread.id };
		outgoing.add(onWay);
		sender
			.send("comments", entryId, body)
			.then((failure) => {
				outgoing.delete(onWay);
				if (failure === null) return;
				const stored = findThread(store.memory, entryId, thread.id);
				if (stored !== null && stored.comments.length === 0) {
					takeThread(entryId, thread.id);
					drawEntry(entryId);
				}
				notice(`Not saved: ${failure}`);
			})
			.catch((error) => console.error("A highlight not drawn:", error));
	}

	function removeHighlight(view: CommentView, threadId: string) {
		const entryId = view.entry.id;
		const thread = findThread(store.memory, entryId, threadId);
		if (thread === null) return;
		const position = takeThread(entryId, threadId);
		drawView(view);
		const body: CommentsChange = {
			entryId: entryId,
			thread: threadPlace(thread),
			save: [],
			delete: [],
			highlight: false,
		};
		const onWay: Outgoing = { entryId: entryId, dropThread: threadId };
		outgoing.add(onWay);
		sender
			.send("comments", entryId, body)
			.then((failure) => {
				outgoing.delete(onWay);
				if (failure === null) return;
				if (findThread(store.memory, entryId, threadId) === null) {
					const threads = threadList(store.memory, entryId).slice();
					threads.splice(Math.min(position, threads.length), 0, thread);
					store.memory[entryId] = threads;
					drawEntry(entryId);
				}
				notice(`Not removed: ${failure}`);
			})
			.catch((error) => console.error("A highlight not drawn:", error));
	}

	function takeThread(entryId: string, threadId: string) {
		const threads = threadList(store.memory, entryId);
		const position = threads.findIndex(
			(stored) => isJsonObject(stored) && stored.id === threadId,
		);
		const kept = threads.filter(
			(stored) => !isJsonObject(stored) || stored.id !== threadId,
		);
		if (kept.length) store.memory[entryId] = kept;
		else delete store.memory[entryId];
		return position;
	}

	function drawEntry(entryId: string) {
		for (const view of store.views.values()) {
			if (view.entry.id === entryId) drawView(view);
		}
	}

	// Keep what the site lacks
	function replace(fresh: AllComments) {
		const changing = new Set<string>();
		for (const change of outgoing) changing.add(change.entryId);
		for (const [id, warning] of store.warnings) {
			if (unsaved(id)) changing.add(warning.entryId);
		}
		const changes = [...outgoing];
		const unstored = {
			sending: (id: string) =>
				unsaved(id) || changes.some((change) => change.save?.includes(id)),
			deleting: (id: string) =>
				changes.some((change) => change.delete?.includes(id)),
			addingThread: (id: string) =>
				changes.some((change) => change.addThread === id),
			droppingThread: (id: string) =>
				changes.some((change) => change.dropThread === id),
		};
		const next: AllComments = Object.assign(Object.create(null), fresh);
		for (const entryId of changing) {
			const merged = mergeThreads(
				threadList(fresh, entryId),
				threadList(store.memory, entryId),
				unstored,
			);
			if (merged.length > 0) next[entryId] = merged;
			else delete next[entryId];
		}
		store.memory = next;
		settle(fresh);
		drawAll();
		watch();
	}

	function entryView(entry: Entry, fields: CommentFields) {
		const view: CommentView = {
			entry: entry,
			fields: fields,
			article: null,
			draft: null,
			cards: [],
			addButton: railButton("comment-add", "message-square-plus", "Comment"),
			countButton: el("button", {
				type: "button",
				class: "rail-button comment-count",
				hidden: "",
			}),
			column: el("div", { class: "entry__comments" }),
		};
		view.addButton.addEventListener("click", () => {
			openDraft(view, {
				kind: "new",
				field: null,
				passage: null,
				occurrence: null,
				text: "",
			});
		});
		view.countButton.addEventListener("click", () => openPanel(view, null));
		return view;
	}

	function attach(view: CommentView, article: HTMLElement) {
		view.article = article;
		store.views.set(article, view);
	}

	function sameTarget(a: Draft, b: Draft) {
		if (a.kind === "new" && b.kind === "new")
			return (
				a.field === b.field &&
				a.passage === b.passage &&
				a.occurrence === b.occurrence
			);
		if (a.kind === "reply" && b.kind === "reply")
			return a.threadId === b.threadId;
		if (a.kind === "edit" && b.kind === "edit")
			return a.threadId === b.threadId && a.commentId === b.commentId;
		return false;
	}

	function openDraft(view: CommentView, draft: Draft) {
		const current = view.draft;
		if (current && sameTarget(current, draft)) {
			draft = current;
		} else if (
			current &&
			current.text.trim() !== "" &&
			!window.confirm("Discard the comment you started?")
		) {
			draft = current;
		}
		draft.focus = true;
		view.draft = draft;
		lastDraftView = view;
		if (columnQuery.matches) drawView(view);
		else openPanel(view, null);
	}

	function closeDraft(view: CommentView) {
		view.draft = null;
		drawView(view);
		// Nothing left to show
		if (panelView === view && panelBody.childElementCount === 0)
			panel.dialog.close();
	}

	function openPanel(view: CommentView, threadId: string | null) {
		const previous = panelView;
		panelView = view;
		panelThread = threadId;
		if (previous && previous !== view) drawView(previous);
		if (!panel.dialog.open) panel.open(phoneQuery.matches);
		drawView(view);
		if (threadId !== null) focusCard(panelBody, threadId);
	}

	function focusCard(container: Element, threadId: string) {
		const card = container.querySelector(
			`.comment-thread[data-thread="${CSS.escape(threadId)}"]`,
		);
		if (card instanceof HTMLElement) card.focus();
	}

	// Asked before the start
	let wanted: string | null = null;
	function openComments(entryId: string) {
		if (!panel.dialog.isConnected) {
			wanted = entryId;
			return;
		}
		if (columnQuery.matches) return;
		for (const view of store.views.values()) {
			if (view.entry.id === entryId) openPanel(view, null);
		}
	}

	function showThread(view: CommentView, threadId: string) {
		if (columnQuery.matches) focusCard(view.column, threadId);
		else openPanel(view, threadId);
	}

	function saveDraft(view: CommentView, text: string) {
		const draft = view.draft;
		if (draft === null) throw new Error("No comment box to save");
		const entryId = view.entry.id;
		const now = new Date().toISOString();
		if (draft.kind === "new") {
			const comment = { id: newId(), text: text, created: now, edited: null };
			const thread = {
				id: newId(),
				field: draft.field,
				passage: draft.passage,
				occurrence: draft.occurrence,
				comments: [comment],
			};
			commitSave(entryId, thread.id, comment.id, (all) => {
				all[entryId] = threadList(all, entryId).concat([thread]);
			});
		}
		if (draft.kind === "reply") {
			const comment = { id: newId(), text: text, created: now, edited: null };
			commitSave(entryId, draft.threadId, comment.id, (all) => {
				const thread = findThread(all, entryId, draft.threadId);
				if (thread) thread.comments.push(comment);
			});
		}
		if (draft.kind === "edit") {
			commitSave(entryId, draft.threadId, draft.commentId, (all) => {
				const thread = findThread(all, entryId, draft.threadId);
				if (!thread) return;
				for (const comment of thread.comments) {
					if (isJsonObject(comment) && comment.id === draft.commentId) {
						comment.text = text;
						comment.edited = now;
					}
				}
			});
		}
		closeDraft(view);
		// Sheet closes unless asking Claude
		if (
			panel.dialog.open &&
			panel.dialog.classList.contains("comment-panel--sheet")
		) {
			const askedClaude = mentionsClaude(text);
			const target = focusAfterSave(panel.dialog, askedClaude);
			if (target) target.focus({ preventScroll: true });
			else panel.dialog.close();
		}
	}

	function dismissSheet() {
		panel.closeButton.click();
	}

	function deleteComment(view: CommentView, thread: Thread, index: number) {
		if (!window.confirm(deleteQuestion(thread, index))) return;
		commitDelete(view.entry.id, thread, index);
		drawView(view);
	}

	// Load the renderer lazily
	let renderMarkdown: typeof renderClaudeMarkdown | null = null;
	let fetchingRenderer = false;
	function fetchRenderer() {
		if (fetchingRenderer) return;
		fetchingRenderer = true;
		import("./claude-markdown.js")
			.then((module) => {
				renderMarkdown = module.renderClaudeMarkdown;
				drawAll();
			})
			.catch((error) => {
				fetchingRenderer = false;
				console.error("The Markdown renderer did not load:", error);
			});
	}

	function replyBox(boxClass: string, text: string) {
		if (renderMarkdown === null) {
			fetchRenderer();
			return el("p", { class: boxClass }, text);
		}
		const box = el("div", { class: `${boxClass} comment__text--markdown` });
		box.append(renderMarkdown(text));
		return box;
	}

	function drawView(view: CommentView) {
		const stored = store.memory[view.entry.id];
		const threads = usableThreads(stored);
		if (
			stored !== undefined &&
			(!Array.isArray(stored) || threads.length < stored.length)
		) {
			console.warn(
				`Comments on ${view.entry.id} that can't be shown were skipped:`,
				stored,
			);
		}
		keepOrphanedText(view, threads);
		const draft = view.draft;
		// Keep focus across redraws
		const active = document.activeElement;
		let caret: number | null = null;
		const boxHadFocus =
			active instanceof HTMLTextAreaElement &&
			(view.column.contains(active) || panelBody.contains(active));
		if (draft && boxHadFocus) caret = active.selectionStart;

		// Wrap each thread's passage
		for (const name of ["title", "abstract"] as const) {
			const fieldElement = view.fields[name];
			if (fieldElement) unwrapPassages(fieldElement);
		}
		const RANK = { title: 1, abstract: 2 };
		const items: PlacedCard[] = [];
		function place(
			thread: Thread | null,
			anchor: PassageAnchor | WholeAnchor | WholeDraftAnchor,
			id: string,
		) {
			const item: PlacedCard = {
				thread: thread,
				rank: 0,
				start: 0,
				missing: false,
			};
			if (!anchor.field) return item;
			const field = anchor.field;
			const passage = anchor.passage;
			const element = view.fields[field];
			if (!element) {
				item.missing = true;
				return item;
			}
			const start = findPassage(
				fieldText(element).text,
				passage,
				anchor.occurrence,
			);
			if (start === -1) {
				item.missing = true;
				return item;
			}
			wrapPassage(element, start, start + passage.length, id);
			const mark = element.querySelector(
				`mark.comment-mark[data-thread="${CSS.escape(id)}"]`,
			);
			// Tab reaches the first piece
			const kind = thread?.comments.length === 0 ? "Highlight" : "Commented";
			mark?.setAttribute("tabindex", "0");
			mark?.setAttribute("role", "button");
			mark?.setAttribute("aria-label", `${kind}: ${passage}`);
			item.rank = RANK[field];
			item.start = start;
			return item;
		}
		for (const thread of threads) items.push(place(thread, thread, thread.id));
		let draftItem: PlacedCard | null = null;
		if (draft && draft.kind === "new") {
			draftItem = place(null, draft, "new");
			items.push(draftItem);
		}
		// Whole entry, title, abstract
		items.sort((a, b) => {
			if (a.rank !== b.rank) return a.rank - b.rank;
			return a.start - b.start;
		});

		// Count threads with comments
		let commented = 0;
		for (const thread of threads) {
			if (thread.comments.length > 0) commented += 1;
		}
		view.countButton.hidden = commented === 0;
		view.countButton.setAttribute("aria-label", `Comments: ${commented}`);
		view.countButton.setAttribute("title", `Comments: ${commented}`);
		view.countButton.textContent = String(commented);

		const inPanel = panelView === view;
		const cards: Card[] = [];
		for (const item of items) {
			// Highlights alone get no card
			const thread = item.thread;
			if (
				thread !== null &&
				thread.comments.length === 0 &&
				!(draft && draft.kind === "reply" && draft.threadId === thread.id)
			)
				continue;
			let node: HTMLElement | null = null;
			let anchor: Element = view.fields.title;
			if (item.thread === null) {
				node = el("div", { class: "comment-draft" });
				if (draft && draft.kind === "new" && draft.passage && inPanel) {
					const quote = el(
						"blockquote",
						{ class: "comment-thread__quote" },
						draft.passage,
					);
					typeset(quote);
					node.append(quote);
				}
				node.append(editor(view));
				if (item.rank)
					anchor =
						articleOf(view).querySelector(
							'mark.comment-mark[data-thread="new"]',
						) || anchor;
			} else {
				node = threadCard(view, item.thread, item.missing, inPanel);
				if (item.rank)
					anchor =
						articleOf(view).querySelector(
							'mark.comment-mark[data-thread="' +
								CSS.escape(item.thread.id) +
								'"]',
						) || anchor;
			}
			cards.push({ node: node, anchor: anchor });
		}

		view.cards = [];
		if (inPanel) {
			panelBody.replaceChildren(...cards.map((card) => card.node));
			view.column.replaceChildren();
		} else if (columnQuery.matches) {
			view.column.replaceChildren(...cards.map((card) => card.node));
			view.cards = cards;
		} else {
			view.column.replaceChildren();
		}

		// Focus a freshly opened box
		let holder: HTMLElement = view.column;
		if (inPanel) holder = panelBody;
		const box = holder.querySelector(".comment-editor textarea");
		if (
			box instanceof HTMLTextAreaElement &&
			draft &&
			(draft.focus || caret !== null)
		) {
			// Place first so focus scrolls
			placeAll();
			draft.focus = false;
			// Don't scroll behind the sheet
			box.focus({ preventScroll: inPanel && phoneQuery.matches });
			let at = box.value.length;
			if (caret !== null) at = caret;
			box.setSelectionRange(at, at);
		} else {
			placeSoon();
		}
	}

	function drawAll() {
		for (const view of store.views.values()) drawView(view);
	}

	function drawIn(container: Element) {
		for (const view of store.views.values()) {
			if (view.article !== null && container.contains(view.article)) {
				drawView(view);
			}
		}
	}

	function start() {
		document.body.append(selection.buttons, selection.menu, panel.dialog);
		selection.listen();
		watch();

		// Crossing 1386 px moves cards
		columnQuery.addEventListener("change", () => {
			if (columnQuery.matches && panel.dialog.open) panel.dialog.close();
			drawAll();
			// Box continues in the panel
			if (!columnQuery.matches && lastDraftView && lastDraftView.draft)
				openPanel(lastDraftView, null);
		});
		// Place cards after relayout
		window.addEventListener("resize", placeAll);
		document.fonts.ready.then(placeAll);
		for (const details of document.querySelectorAll("main details"))
			details.addEventListener("toggle", placeAll);

		drawAll();
		if (wanted !== null) openComments(wanted);
	}

	return {
		entryView: entryView,
		attach: attach,
		start: start,
		placeAll: placeAll,
		drawIn: drawIn,
		replace: replace,
		holdsUnsaved: holdsUnsaved,
		answering: answering,
		threadsOf: (entryId) => usableThreads(store.memory[entryId]),
		sheet: panel.dialog,
		sheetHandle: panel.handle,
		dismissSheet: dismissSheet,
		openComments: openComments,
		highlightSelection: selection.highlightSelection,
		commentOnSelection: selection.commentOnSelection,
	};
}
