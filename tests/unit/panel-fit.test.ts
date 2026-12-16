import { test } from "vitest";

test.todo(
	"an open side panel moves the reading column left just enough to leave a 16px gap between the entry's buttons and the panel",
);

test.todo(
	"when the reading column can't move further left without leaving the window's 16px margin, the side panel narrows it by the rest",
);

test.todo(
	"a side panel that already clears the entry's buttons moves and narrows nothing",
);

test.todo("closing the side panel puts the reading column back where it was");

test.todo("a side panel opened as a phone sheet moves and narrows nothing");
