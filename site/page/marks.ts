// Read marks, likes and dislikes
import { type OwnerRoute, type Sender, sendOrRollBack } from "./owner.ts";

type Marks<Mark> = Record<string, Mark>;

type MarksStore<Mark> = {
	send: (id: string, change: object) => void;
	replace: (fresh: Marks<Mark>) => void;
};

function putMark<Mark extends object>(
	marks: Marks<Mark>,
	id: string,
	mark: Mark | undefined,
): void {
	if (mark === undefined) delete marks[id];
	else marks[id] = { ...mark };
}

// Prototype-free, so __proto__ is safe
export function copyMarks<Mark extends object>(
	marks: Marks<Mark>,
): Marks<Mark> {
	const copy: Marks<Mark> = Object.create(null);
	for (const id of Object.keys(marks)) putMark(copy, id, marks[id]);
	return copy;
}

// Marks change in place
export function createMarksStore<Mark extends object>(options: {
	marks: Marks<Mark>;
	route: OwnerRoute;
	sender: Sender;
	notice: (text: string) => void;
	errorLabel: string;
	afterRollBack: () => void;
}): MarksStore<Mark> {
	const { marks, route, sender } = options;
	// What the site holds
	let siteMarks = copyMarks(marks);

	// The page already shows it
	function send(id: string, change: object) {
		const sent = marks[id];
		sendOrRollBack(
			sender,
			route,
			id,
			change,
			{
				stored: () => putMark(siteMarks, id, sent),
				superseded: () => sender.pending(route, id),
				rollBack: () => {
					putMark(marks, id, siteMarks[id]);
					options.afterRollBack();
				},
			},
			options.notice,
			options.errorLabel,
		);
	}

	function replace(fresh: Marks<Mark>) {
		for (const id of [...Object.keys(marks), ...Object.keys(fresh)]) {
			if (!sender.pending(route, id)) putMark(marks, id, fresh[id]);
		}
		siteMarks = copyMarks(fresh);
	}

	return { send: send, replace: replace };
}
