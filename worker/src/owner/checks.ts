import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import {
	type CommentsChange,
	type FeedbackChange,
	isDepth,
	MAX_ID_LENGTH,
	OWNER_TEXT_CHARS,
	type PageComment,
	type ReadChange,
	type StandoutChange,
	type TagsChange,
	type TakeawayChange,
	type ThreadPlace,
} from "../../../shared/owner-protocol.ts";
import { isDay } from "../../../shared/text.ts";
import { BodyProblem } from "../respond.ts";

const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function must(met: boolean, problem: string): asserts met {
	if (!met) {
		throw new BodyProblem(problem);
	}
}

// Own fields only, none inherited
function objectOf(value: unknown, problem: string): JsonObject {
	must(isJsonObject(value), problem);
	return Object.assign(Object.create(null), value);
}

export function isId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= MAX_ID_LENGTH
	);
}

function idOf(value: unknown, name: string): string {
	must(
		isId(value),
		`${name} must be text of at most ${MAX_ID_LENGTH} characters`,
	);
	return value;
}

function dayOf(value: unknown): string {
	must(isDay(value), "date must be YYYY-MM-DD");
	return value;
}

function ownerTextOf(
	value: unknown,
	name: string,
	notText = `${name} must be text`,
): string {
	must(typeof value === "string", notText);
	must(
		value.length <= OWNER_TEXT_CHARS,
		`${name} is too long: at most ${OWNER_TEXT_CHARS} characters`,
	);
	return value;
}

function isUtcTime(value: unknown): value is string {
	return (
		typeof value === "string" &&
		UTC_TIME.test(value) &&
		!Number.isNaN(Date.parse(value))
	);
}

function timesOf(value: JsonObject, name: string) {
	const { created, edited = null } = value;
	must(isUtcTime(created), `${name}'s created must be a UTC time`);
	must(
		edited === null || isUtcTime(edited),
		`${name}'s edited must be a UTC time or null`,
	);
	return { created: created, edited: edited };
}

export function readChangeOf(value: unknown): ReadChange {
	const body = objectOf(value, "body is not an object");
	const id = idOf(body.id, "id");
	const depth = body.depth;
	must(
		depth === null || isDepth(depth),
		'depth must be "abstract", "paper", "read" or null',
	);
	return { id: id, depth: depth, date: dayOf(body.date) };
}

export function tagsChangeOf(value: unknown): TagsChange {
	const body = objectOf(value, "body is not an object");
	const id = idOf(body.id, "id");
	const { tag, on } = body;
	must(
		tag === "toRead" || tag === "learnFirst",
		'tag must be "toRead" or "learnFirst"',
	);
	must(typeof on === "boolean", "on must be true or false");
	return { id: id, tag: tag, on: on };
}

export function feedbackChangeOf(value: unknown): FeedbackChange {
	const body = objectOf(value, "body is not an object");
	const id = idOf(body.id, "id");
	const mark = body.mark;
	must(
		mark === "dislike" || mark === "like" || mark === null,
		'mark must be "dislike", "like" or null',
	);
	return { id: id, mark: mark, date: dayOf(body.date) };
}

export function standoutChangeOf(value: unknown): StandoutChange {
	const body = objectOf(value, "body is not an object");
	const id = idOf(body.id, "id");
	const { marked, note } = body;
	must(
		(marked === undefined) !== (note === undefined),
		"a standout change holds a mark or a note",
	);
	if (note !== undefined) {
		return { id: id, note: ownerTextOf(note, "a note", "note must be text") };
	}
	must(typeof marked === "boolean", "marked must be true or false");
	return { id: id, marked: marked, date: dayOf(body.date) };
}

export function takeawayChangeOf(value: unknown): TakeawayChange {
	const body = objectOf(value, "body is not an object");
	const entryId = idOf(body.entryId, "entryId");
	must(
		(body.save === undefined) !== (body.delete === undefined),
		"a takeaway change holds a save or a delete",
	);
	if (body.delete !== undefined) {
		must(isId(body.delete), "delete must be a takeaway id");
		return { entryId: entryId, delete: body.delete };
	}
	const save = objectOf(body.save, "save must be a takeaway");
	const id = idOf(save.id, "a takeaway id");
	must(
		typeof save.text === "string" && save.text.trim() !== "",
		"a takeaway's text can't be empty",
	);
	const text = ownerTextOf(save.text, "a takeaway's text");
	const question = ownerTextOf(
		save.question ?? "",
		"a takeaway's question",
		"a takeaway's question must be text or null",
	);
	const times = timesOf(save, "a takeaway");
	must(save.source === undefined, "a takeaway's source is the site's to set");
	const asked = question.trim() === "" ? null : question;
	return {
		entryId: entryId,
		save: { id: id, text: text, question: asked, ...times },
	};
}

function commentOf(value: unknown): PageComment {
	const comment = objectOf(value, "a comment is not an object");
	must(
		!Object.hasOwn(comment, "author"),
		"a comment can't name its author: this route saves the owner's comments",
	);
	const id = idOf(comment.id, "a comment id");
	const text = ownerTextOf(comment.text, "a comment's text");
	return { id: id, text: text, ...timesOf(comment, "a comment") };
}

function threadPlaceOf(value: unknown): ThreadPlace {
	const thread = objectOf(value, "a thread is not an object");
	const id = idOf(thread.id, "a thread id");
	const { field = null, passage = null, occurrence = null } = thread;
	must(
		field === "title" || field === "abstract" || field === null,
		'a thread\'s field must be "title", "abstract" or null',
	);
	if (field !== null) {
		must(
			typeof passage === "string" && passage !== "",
			"a thread on a passage must name the passage",
		);
		must(
			Number.isInteger(occurrence) && Number(occurrence) >= 1,
			"a thread's occurrence must be a whole number from 1",
		);
	}
	must(
		passage === null || typeof passage === "string",
		"a thread's passage must be text or null",
	);
	must(
		occurrence === null ||
			(typeof occurrence === "number" && Number.isInteger(occurrence)),
		"a thread's occurrence must be a whole number or null",
	);
	return { id: id, field: field, passage: passage, occurrence: occurrence };
}

export function commentsChangeOf(value: unknown): CommentsChange {
	const body = objectOf(value, "body is not an object");
	const entryId = idOf(body.entryId, "entryId");
	const thread = threadPlaceOf(body.thread);
	const { save, delete: removed, highlight } = body;
	must(
		Array.isArray(save) && Array.isArray(removed),
		"save and delete must be lists",
	);
	must(
		highlight === undefined || typeof highlight === "boolean",
		"highlight must be true or false",
	);
	must(
		highlight === undefined || thread.field !== null,
		"only a passage can be highlighted",
	);
	must(
		save.length > 0 || removed.length > 0 || highlight !== undefined,
		"save or delete must hold a comment",
	);
	const saved = save.map(commentOf);
	must(removed.every(isId), "delete must hold comment ids");
	return {
		entryId: entryId,
		thread: thread,
		save: saved,
		delete: removed,
		...(highlight !== undefined && { highlight: highlight }),
	};
}
