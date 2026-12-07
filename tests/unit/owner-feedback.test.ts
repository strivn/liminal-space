import { test } from "vitest";

test.todo("Saving a read mark on a paper with no like or dislike stores OK");

test.todo(
	"Saving a read mark on a liked or disliked paper keeps the like or dislike",
);

test.todo("A like or dislike replaces OK");

test.todo("Removing a like or dislike from a read paper stores OK again");

test.todo("Removing a like or dislike from an unread paper leaves no mark");

test.todo("Removing the read mark removes OK but keeps a like or dislike");

test.todo("The feedback route refuses OK: only like, dislike or nothing");

test.todo("A read mark and its OK are written together or not at all");
