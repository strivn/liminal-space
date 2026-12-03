import type { Depth, ReadChange } from "../../shared/owner-protocol.ts";
import { jakartaToday } from "./days.ts";
import { type Sender, sendOrRollBack } from "./owner.ts";
import { copyReadState, toggleRead } from "./state.ts";
import type { ReadState } from "./types.ts";

export type ReadBoard = {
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
	let siteRead = copyReadState(readState);

	function send(id: string) {
		const mark = readState[id];
		let depth: Depth | null = null;
		if (mark !== undefined) depth = mark.depth;
		const change: ReadChange = {
			id: id,
			depth: depth,
			date: jakartaToday(new Date()),
		};
		sendOrRollBack(
			sender,
			"read",
			id,
			change,
			{
				stored: () => {
					delete siteRead[id];
					if (change.depth !== null)
						siteRead[id] = { depth: change.depth, date: change.date };
				},
				superseded: () => sender.pending("read", id),
				rollBack: () => {
					delete readState[id];
					const siteMark = siteRead[id];
					if (siteMark !== undefined)
						readState[id] = { depth: siteMark.depth, date: siteMark.date };
					afterRollBack();
				},
			},
			notice,
			"A read change not drawn:",
		);
	}

	function press(id: string, depth: Depth) {
		toggleRead(readState, id, depth, jakartaToday(new Date()));
		send(id);
		afterChange(id);
	}

	function replace(fresh: ReadState) {
		for (const id of Object.keys(readState)) {
			if (!sender.pending("read", id)) delete readState[id];
		}
		for (const id of Object.keys(fresh)) {
			const mark = fresh[id];
			if (mark !== undefined && !sender.pending("read", id))
				readState[id] = { depth: mark.depth, date: mark.date };
		}
		siteRead = copyReadState(fresh);
	}

	return { press: press, replace: replace };
}
