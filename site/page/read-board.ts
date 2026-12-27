import type { Depth, ReadChange } from "../../shared/owner-protocol.ts";
import { jakartaToday } from "./days.ts";
import { createMarksStore } from "./marks.ts";
import type { Sender } from "./owner.ts";
import { toggleRead } from "./state.ts";
import type { ReadState } from "./types.ts";

type ReadBoard = {
	press: (id: string, depth: Depth) => void;
	replace: (fresh: ReadState) => void;
};

export function createReadBoard(
	readState: ReadState,
	sender: Sender,
	notice: (text: string) => void,
	afterChange: (id: string) => void,
	afterRollBack: () => void,
): ReadBoard {
	const store = createMarksStore({
		marks: readState,
		route: "read",
		sender: sender,
		notice: notice,
		errorLabel: "A read change not drawn:",
		afterRollBack: afterRollBack,
	});

	function press(id: string, depth: Depth) {
		const today = jakartaToday(new Date());
		toggleRead(readState, id, depth, today);
		const change: ReadChange = {
			id: id,
			depth: readState[id]?.depth ?? null,
			date: today,
		};
		store.send(id, change);
		afterChange(id);
	}

	return { press: press, replace: store.replace };
}
