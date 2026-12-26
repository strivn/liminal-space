// Saves comments and highlights

import {
	type CommentsChange,
	openQuestion,
} from "../../../shared/owner-protocol.ts";
import type { CommentStore, Draft } from "../comment-board.ts";
import {
	findThread,
	mergeThreads,
	removeComment,
	threadList,
	threadPlace,
} from "../comments.ts";
import { withdraw } from "../dom.ts";
import { type Sender, UNREACHABLE } from "../owner.ts";
import type {
	AllComments,
	PassageAnchor,
	SavedComment,
	Thread,
} from "../types.ts";
import { newId } from "./passage.ts";

// Changes on their way
type Outgoing = {
	entryId: string;
	save?: string[];
	delete?: string[];
	addThread?: string;
	dropThread?: string;
};
type TakenComment = { comment: SavedComment; index: number };

type SavesNeeds = {
	store: CommentStore;
	sender: Sender;
	notice: (text: string) => void;
	drawEntry: (entryId: string) => void;
	askAbout: (entryId: string, threadId: string) => Promise<void>;
};

export function createSaves(needs: SavesNeeds) {
	const { store, sender, notice, drawEntry, askAbout } = needs;
	const outgoing = new Set<Outgoing>();

	function unsaved(commentId: string) {
		const warning = store.warnings.get(commentId);
		return warning !== undefined && warning.text.startsWith("Not saved");
	}

	function anyUnsaved() {
		return [...store.warnings.keys()].some(unsaved);
	}

	function holdsUnsaved() {
		const saving = [...outgoing].some((change) => change.save !== undefined);
		return saving || anyUnsaved();
	}

	function setThreads(entryId: string, threads: Thread[]) {
		if (threads.length > 0) store.memory[entryId] = threads;
		else delete store.memory[entryId];
	}

	function insertThread(entryId: string, thread: Thread, position = -1) {
		const threads = threadList(store.memory, entryId).slice();
		threads.splice(position === -1 ? threads.length : position, 0, thread);
		setThreads(entryId, threads);
	}

	function takeThread(entryId: string, threadId: string) {
		const threads = threadList(store.memory, entryId);
		const kept = threads.filter((stored) => stored.id !== threadId);
		setThreads(entryId, kept);
		return threads.findIndex((stored) => stored.id === threadId);
	}

	function send(
		change: Outgoing,
		body: CommentsChange,
		answered: (failure: string | null) => void,
		label: string,
	) {
		outgoing.add(change);
		sender
			.send("comments", change.entryId, body)
			.then((failure) => {
				outgoing.delete(change);
				answered(failure);
			})
			.catch((error) => console.error(label, error));
	}

	function saveComment(entryId: string, threadId: string, commentId: string) {
		let resent = unsaved(commentId);
		store.warnings.delete(commentId);
		store.openThreads.add(threadId);
		const thread = findThread(store.memory, entryId, threadId);
		// Nothing to send
		if (thread === null) return;

		// A mention asks Claude
		const question = openQuestion(thread.comments);
		const asking = question?.id === commentId;
		const earlier = store.asks.get(threadId);
		if (asking) {
			store.asks.set(threadId, { kind: "answering", text: "", done: false });
		} else if (earlier?.kind === "refused" && question === null) {
			store.asks.delete(threadId);
		}

		const unsent = thread.comments.filter(
			(comment) => comment.id === commentId || unsaved(comment.id),
		);
		const ids = unsent.map((comment) => comment.id);
		const body = {
			entryId,
			thread: threadPlace(thread),
			// The site sets authors
			save: unsent.map(({ author: _author, ...comment }) => comment),
			delete: [],
		};
		const answered = (failure: string | null) => {
			if (failure !== null) {
				if (asking) store.asks.delete(threadId);
				const text = `Not saved: ${failure}`;
				store.warnings.set(commentId, { text, entryId });
				drawEntry(entryId);
				notice(text);
				return;
			}
			// Redraw only after a warning
			const cleared = ids.filter((id) => store.warnings.delete(id));
			if (cleared.length > 0) {
				drawEntry(entryId);
				resent = true;
			}
			if (resent && !anyUnsaved()) withdraw(`Not saved: ${UNREACHABLE}`);
			if (asking) {
				askAbout(entryId, threadId).catch((error) =>
					console.error("Claude's answer not drawn:", error),
				);
			}
		};
		send({ entryId, save: ids }, body, answered, "A comment change not drawn:");
	}

	function saveDraft(entryId: string, draft: Draft, text: string) {
		const now = new Date().toISOString();
		if (draft.kind === "edit") {
			const thread = findThread(store.memory, entryId, draft.threadId);
			for (const comment of thread?.comments ?? []) {
				if (comment.id === draft.commentId) {
					comment.text = text;
					comment.edited = now;
				}
			}
			saveComment(entryId, draft.threadId, draft.commentId);
			return;
		}
		const comment = { id: newId(), text, created: now, edited: null };
		if (draft.kind === "reply") {
			const thread = findThread(store.memory, entryId, draft.threadId);
			thread?.comments.push(comment);
			saveComment(entryId, draft.threadId, comment.id);
			return;
		}
		const { kind: _kind, text: _text, focus: _focus, ...anchor } = draft;
		const thread = { id: newId(), ...anchor, comments: [comment] };
		insertThread(entryId, thread);
		saveComment(entryId, thread.id, comment.id);
	}

	function deleteComment(entryId: string, thread: Thread, index: number) {
		const comment = thread.comments[index];
		if (comment === undefined)
			throw new Error(`Thread ${thread.id} has no comment ${index}`);
		const threads = threadList(store.memory, entryId);
		// Remember places to restore
		const position = threads.findIndex((stored) => stored.id === thread.id);
		const taken = thread.comments
			.map((each, at) => ({ comment: each, index: at }))
			.filter((each) => index === 0 || each.index === index);
		setThreads(entryId, removeComment(threads, thread.id, comment.id));
		store.warnings.delete(comment.id);

		const ids = taken.map((each) => each.comment.id);
		const change: Outgoing = { entryId, delete: ids };
		if (index === 0 && findThread(store.memory, entryId, thread.id) === null)
			change.dropThread = thread.id;
		const body = {
			entryId,
			thread: threadPlace(thread),
			save: [],
			delete: ids,
		};
		const answered = (failure: string | null) => {
			if (failure === null) {
				// Gone comments need no warning
				for (const id of ids) store.warnings.delete(id);
				return;
			}
			putBack(entryId, thread, position, taken);
			const text = `Not deleted: ${failure}`;
			store.warnings.set(comment.id, { text, entryId });
			drawEntry(entryId);
		};
		send(change, body, answered, "A comment change not drawn:");
	}

	function putBack(
		entryId: string,
		thread: Thread,
		position: number,
		taken: TakenComment[],
	) {
		const current = findThread(store.memory, entryId, thread.id);
		const comments = current?.comments ?? [];
		for (const { comment, index } of taken) {
			if (!comments.some((each) => each.id === comment.id))
				comments.splice(index, 0, comment);
		}
		if (current !== null) return;
		const {
			answering: _answering,
			highlight: _highlight,
			...restored
		} = thread;
		insertThread(entryId, { ...restored, comments }, position);
	}

	function sendHighlight(
		change: Outgoing,
		thread: Thread,
		highlight: boolean,
		undo: () => boolean,
	) {
		const body = {
			entryId: change.entryId,
			thread: threadPlace(thread),
			save: [],
			delete: [],
			highlight,
		};
		const answered = (failure: string | null) => {
			if (failure === null) return;
			if (undo()) drawEntry(change.entryId);
			notice(`Not ${highlight ? "saved" : "removed"}: ${failure}`);
		};
		send(change, body, answered, "A highlight not drawn:");
	}

	function addHighlight(entryId: string, anchor: PassageAnchor) {
		const id = newId();
		const thread = { id, ...anchor, highlight: true, comments: [] };
		insertThread(entryId, thread);
		sendHighlight({ entryId, addThread: id }, thread, true, () => {
			const stored = findThread(store.memory, entryId, id);
			if (stored?.comments.length !== 0) return false;
			takeThread(entryId, id);
			return true;
		});
	}

	function removeHighlight(entryId: string, threadId: string) {
		const thread = findThread(store.memory, entryId, threadId);
		if (thread === null) return;
		const position = takeThread(entryId, threadId);
		sendHighlight({ entryId, dropThread: threadId }, thread, false, () => {
			if (findThread(store.memory, entryId, threadId) !== null) return false;
			insertThread(entryId, thread, position);
			return true;
		});
	}

	// Keep what the site lacks
	function mergeInto(fresh: AllComments): AllComments {
		const changes = [...outgoing];
		const changing = new Set(changes.map((change) => change.entryId));
		for (const [id, warning] of store.warnings) {
			if (unsaved(id)) changing.add(warning.entryId);
		}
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
		return next;
	}

	return {
		unsaved,
		holdsUnsaved,
		saveComment,
		saveDraft,
		deleteComment,
		addHighlight,
		removeHighlight,
		mergeInto,
	};
}
