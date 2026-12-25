import {
	FIRST_DAYS,
	INDEX_PATH,
	type IndexDay,
	NEWEST_PATH,
	SEARCH_PATH,
	SELECTED_PATH,
	type SearchEntry,
	type SiteIndex,
} from "../../shared/site-data-shape.ts";
import { isDay } from "../../shared/text.ts";
import { checkDigests } from "./check.ts";
import { createCommentBoard } from "./comment-board.ts";
import { countDays, renderContents, trackCurrent } from "./contents.ts";
import {
	createMonthLoader,
	fetchJson,
	isOwnerPage,
	type MonthLoader,
	readIndex,
	readNewestFile,
	readSearchFile,
	searchEntriesOf,
	siteFile,
} from "./data.ts";
import { dayLabel, headerDay, jakartaToday, mergeDays } from "./days.ts";
import {
	announce,
	el,
	NOTICE_MS,
	startStatusRegion,
	status,
	targetElement,
} from "./dom.ts";
import { type EntryControls, renderEntry, type Typesetting } from "./entry.ts";
import { createFeedFilter } from "./feed-filter.ts";
import { createFeedbackBoard } from "./feedback-board.ts";
import { drawHeatmap, drawHeatStrip, hideCaptionOnEscape } from "./heatmap.ts";
import { refreshIcon } from "./icons.ts";
import { createMonths, skippedWarning } from "./months.ts";
import { holdNewDay, loadNewDayOnReturn, newestDayOf } from "./new-day.ts";
import {
	listenForThreadRequests,
	notificationButton,
	onThreadRequest,
	showBadge,
	switchComes,
	unreadToday,
} from "./notifications.ts";
import { showSubjects } from "./openalex-lines.ts";
import {
	askBeforeLeaving,
	createSender,
	createStateRefresh,
	holdsUnsavedText,
	loadOwnerState,
	OWNER_API,
	notice as ownerNotice,
	refreshOnReturn,
	reloadPage,
	type Sender,
	SIGNED_IN_AGAIN,
	signInAgainOnce,
} from "./owner.ts";
import { heatmapData, type PageModel } from "./page-model.ts";
import { createPermalinks } from "./permalinks.ts";
import {
	PHONE_QUERY,
	placeLine,
	searchInBarMenu,
	startPhoneGestures,
} from "./phone.ts";
import { drawBarProgress, drawProgress } from "./progress.ts";
import { createReadBoard } from "./read-board.ts";
import {
	refreshKeepingPlace,
	restoreReadingPlace,
	startSavingPlace,
} from "./reading-place.ts";
import { showScoutLogs } from "./scout-logs.ts";
import { createSearch, notesOfThreads, type SearchDeps } from "./search.ts";
import {
	type FeedView,
	feedViewOf,
	isEntryAddress,
	isFeedView,
	openingView,
	type View,
} from "./selected.ts";
import { fetchMarkedPapers } from "./selected-data.ts";
import { createSelected, type Selected } from "./selected-page.ts";
import { type MarkedPaper, markKicker } from "./selected-view.ts";
import { createShelf } from "./shelf.ts";
import { listenForShortcuts } from "./shortcuts.ts";
import { createStandoutBoard, type StandoutBoard } from "./standout-board.ts";
import { emptyState } from "./state.ts";
import { startStudy } from "./study.ts";
import { createTagBoard } from "./tag-board.ts";
import { createTakeawayBoard } from "./takeaway-board.ts";
import { contentsGroups } from "./text.ts";
import type { Day, OwnerData, ReadState, Skipped } from "./types.ts";
import { createViews } from "./views.ts";

function narrowPage() {
	const page = document.getElementById("page");
	if (page === null) throw new Error("index.html has no #page");
	page.classList.remove("page--with-contents");
}

function wordsFilesOf(index: SiteIndex): Map<string, string> {
	const files = new Map<string, string>();
	for (const day of index.days) {
		for (const entry of day.entries) {
			if (entry.study !== undefined) files.set(entry.id, entry.study);
		}
	}
	return files;
}

async function readSiteFile(path: string): Promise<unknown> {
	const answer = await fetchJson(path);
	if (answer.status !== 200)
		throw new Error(`${path} answered ${answer.status}`);
	return answer.json;
}

function removeLoading(main: HTMLElement) {
	main.querySelector(".loading")?.remove();
}

async function fetchSearchEntries(): Promise<SearchEntry[] | null> {
	const answer = await fetchJson(siteFile(SEARCH_PATH));
	const file = answer.status === 200 ? readSearchFile(answer.json) : null;
	if (file === null) console.warn(`${SEARCH_PATH} couldn't be read`);
	return file === null ? null : file.entries;
}

// allDrawn: everything has arrived
type Drawn = { allDrawn: Promise<void> };

const ALL_DRAWN: Drawn = { allDrawn: Promise.resolve() };

export async function start(): Promise<Drawn> {
	const main = document.getElementById("digests");
	if (main === null) throw new Error("index.html has no #digests");
	const failed = () => {
		removeLoading(main);
		narrowPage();
		const retry = el(
			"button",
			{ type: "button", class: "comment-action" },
			"Try again",
		);
		retry.addEventListener("click", reloadPage);
		main.append(
			status("danger", "Couldn't load digests"),
			el("div", { class: "comment__actions" }, retry),
		);
		announce("Couldn't load digests", "quiet", NOTICE_MS);
	};

	// Status region comes first
	startStatusRegion();
	const setRefresh = startRefresh();
	if (isOwnerPage()) {
		listenForThreadRequests();
		// Room before any list draws
		if (switchComes())
			document
				.getElementById("freshness")
				?.classList.add("masthead__meta--switch");
	}
	try {
		return await drawFromData(main, failed, setRefresh);
	} finally {
		removeLoading(main);
		main.removeAttribute("aria-busy");
	}
}

// Works before anything loads
function startRefresh(): (action: () => void) => void {
	const button = document.querySelector<HTMLElement>(".phone-bar__refresh");
	if (button === null) throw new Error("index.html has no Refresh button");
	let action = reloadPage;
	button.append(refreshIcon());
	button.addEventListener("click", () => action());
	return (next) => {
		action = next;
	};
}

type SetRefresh = ReturnType<typeof startRefresh>;

async function drawFromData(
	main: HTMLElement,
	failed: () => void,
	setRefresh: SetRefresh,
): Promise<Drawn> {
	const views = createViews(isOwnerPage());
	const selectedLoad = startSelected(views);
	const newestLoad = fetchJson(siteFile(NEWEST_PATH));
	const answer = await fetchJson(siteFile(INDEX_PATH));
	let index: SiteIndex | null = null;
	if (answer.status === 200) index = readIndex(answer.json);
	const giveUp = () => {
		failed();
		views.showOpening();
		return { allDrawn: showWithoutFeed(views, selectedLoad) };
	};
	if (index === null) return giveUp();
	const days = index.days.filter((day) => isDay(day.date));
	const loadMonth = createMonthLoader(index);
	const newestDay = days[0];
	let lines: unknown[] = [];
	// Days the lines don't cover
	let unloadedDays: IndexDay[] = [];
	if (newestDay !== undefined) {
		const newest = await newestLoad;
		const first =
			newest.status === 200 ? readNewestFile(newest.json, days) : null;
		if (first !== null) {
			lines = first;
			const covered = new Set(first.map((line) => line.date));
			unloadedDays = days.filter((day) => !covered.has(day.date));
		} else {
			try {
				lines = await loadMonth(newestDay.month);
			} catch (error) {
				console.error("Newest month not loaded:", error);
				return giveUp();
			}
			unloadedDays = days.filter((day) => day.month !== newestDay.month);
		}
	}
	const started = await selectedLoad;
	if (started === null) return ALL_DRAWN;
	// Selected's papers download first
	if (isOwnerPage() && openingView(location.hash, true) === "selected")
		await started.selected.load();
	// Public entries link to Selected
	const published = isOwnerPage() ? [] : await started.selected.load();
	removeLoading(main);
	return render(
		main,
		lines,
		unloadedDays,
		loadMonth,
		started,
		{ index: index, papers: published },
		wordsFilesOf(index),
		fetchSearchEntries,
		setRefresh,
	);
}

const STATE_FAILED = "Couldn't load your reading state";

type Started = {
	owner: OwnerData | null;
	// Owner's state not read yet
	state: { missing: boolean };
	sender: Sender;
	notice: (text: string) => void;
	standoutBoard: StandoutBoard;
	selected: Selected;
	views: ReturnType<typeof createViews>;
};

// Selected doesn't await the feed
async function startSelected(
	views: ReturnType<typeof createViews>,
): Promise<Started | null> {
	const root = document.getElementById("selected-view");
	if (root === null) throw new Error("index.html has no #selected-view");
	const ownerPage = isOwnerPage();
	const opens = openingView(location.hash, ownerPage) === "selected";
	const address = ownerPage ? `${OWNER_API}selected` : siteFile(SELECTED_PATH);
	// Asked alongside the state
	const early = opens ? fetchMarkedPapers(address) : null;
	const answer = ownerPage ? await loadOwnerState() : null;
	if (answer === "refused" && signInAgainOnce(sessionStorage, location))
		return null;
	if (answer !== null && answer !== "refused") {
		try {
			sessionStorage.removeItem(SIGNED_IN_AGAIN);
		} catch {}
	}
	// Refused draws the public page
	const state = { missing: ownerPage && answer === null };
	let owner = answer === "refused" ? null : answer;
	if (state.missing) owner = emptyState();
	const sender = createSender(() => state.missing);
	let notice = (text: string) => console.warn(text);
	if (owner !== null) notice = ownerNotice;
	const standoutBoard = createStandoutBoard(
		owner?.standouts ?? Object.create(null),
		sender,
		notice,
	);
	const selected = createSelected(
		root,
		address,
		owner === null ? null : standoutBoard,
		early,
		() => !state.missing,
	);
	if (owner !== null)
		askBeforeLeaving([standoutBoard.holdsUnsaved, selected.holdsTyped]);
	// Public entries need them too
	if (opens || !ownerPage) {
		const loaded = selected.load();
		if (opens)
			loaded
				.then(() => {
					selected.draw();
					views.showOpening();
				})
				.catch((error) => console.error("Selected not drawn:", error));
	}
	return { owner, state, sender, notice, standoutBoard, selected, views };
}

// A failure asks again
function logsReader(): () => void {
	let drawn = false;
	return () => {
		if (drawn) return;
		drawn = true;
		const root = document.getElementById("logs-view");
		if (root === null) throw new Error("index.html has no #logs-view");
		showScoutLogs(root)
			.then((read) => {
				drawn = read;
			})
			.catch((error) => {
				drawn = false;
				console.error("The scout logs failed:", error);
			});
	};
}

// Selected and Logs need none
async function showWithoutFeed(
	views: Started["views"],
	selectedLoad: Promise<Started | null>,
) {
	const started = await selectedLoad;
	if (started === null) return;
	const readLogs = logsReader();
	views.connect(
		() => null,
		(view) => {
			if (view === "selected") started.selected.draw();
			else if (view === "logs") readLogs();
		},
	);
}

function drawHeader(
	header: HTMLElement,
	days: Day[],
	today: string,
	owner: boolean,
	warning: HTMLElement | null,
): HTMLElement | null {
	const named = headerDay(days, today);
	if (named === null) throw new Error("No header day for a page with days");
	header.append(named.day);
	if (named.warning !== null) header.append(status("warning", named.warning));
	let progressLine: HTMLElement | null = null;
	if (owner) {
		progressLine = el("div", { class: "progress" });
		header.append(progressLine);
		const notifications = notificationButton();
		if (notifications !== null) header.append(notifications);
	}
	if (warning) header.append(warning);
	return progressLine;
}

function startSearch(
	main: HTMLElement,
	model: PageModel,
	contents: ReturnType<typeof renderContents>,
	onFilter: () => void,
	deps: Omit<SearchDeps, "onChange">,
) {
	const root = document.getElementById("search");
	if (root === null) throw new Error("index.html has no #search");
	searchInBarMenu(root, contents);
	let shownNow: ReadonlySet<string> = new Set();
	let subjectsNow: readonly string[] = [];
	const filter = createFeedFilter(
		{
			main: main,
			newest: model.newest,
			newestSection: model.newestSection,
			older: model.olderPairs,
			contents: contents,
			onFilter: onFilter,
		},
		{ reset: () => search.reset(), anyTime: () => search.showAnyTime() },
	);
	const search = createSearch(root, model.newestDate, {
		...deps,
		onChange: (shown, opensDays, subjects, atStart) => {
			shownNow = shown;
			const same =
				subjects.length === subjectsNow.length &&
				subjects.every((subject, at) => subject === subjectsNow[at]);
			subjectsNow = subjects;
			if (!same) showSubjects(main, subjects);
			filter.show(shown, opensDays, atStart);
		},
	});

	main.addEventListener("click", (event) => {
		const button = targetElement(event).closest<HTMLElement>("[data-subject]");
		const article = button?.closest("article.entry");
		const subject = button?.dataset.subject;
		if (article === null || article === undefined || subject === undefined)
			return;
		const before = article.getBoundingClientRect().top;
		search.focusOn(subject);
		if (window.matchMedia(PHONE_QUERY).matches) contents.open = true;
		if (article.closest("[hidden]") !== null) return;
		const moved = article.getBoundingClientRect().top - before;
		if (moved !== 0) window.scrollBy(0, moved);
	});
	return {
		search: search,
		filter: filter,
		isShown: (id: string) => shownNow.has(id),
		subjects: () => subjectsNow,
	};
}

// The reader's line stays put
function holdingPlace(main: HTMLElement, top: number, change: () => void) {
	const line = [
		...main.querySelectorAll<HTMLElement>(".entry__title, .entry p"),
	].find(
		(one) =>
			one.getClientRects().length > 0 && one.getBoundingClientRect().top >= top,
	);
	const before = line?.getBoundingClientRect().top ?? 0;
	change();
	if (line === undefined || window.scrollY === 0) return;
	window.scrollBy(0, line.getBoundingClientRect().top - before);
}

// What the sticky bar covers
function barBottom(): number {
	if (!window.matchMedia(PHONE_QUERY).matches) return 0;
	const phoneBar = document.querySelector<HTMLElement>(".phone-bar");
	const viewsNav = document.querySelector<HTMLElement>(".views-nav");
	if (phoneBar === null || viewsNav === null)
		throw new Error("index.html has no .phone-bar or .views-nav");
	return placeLine(phoneBar, viewsNav);
}

function startReadingPlace(
	main: HTMLElement,
	setRefresh: SetRefresh,
	viewShown: () => View,
) {
	restoreReadingPlace(barBottom, isEntryAddress(location.hash), Date.now());
	const keepPlace = startSavingPlace(main, barBottom);
	setRefresh(() => {
		// The reload opens this view
		history.replaceState(null, "", `#${viewShown()}`);
		refreshKeepingPlace(keepPlace);
	});
}

function render(
	main: HTMLElement,
	lines: unknown[],
	unloadedDays: IndexDay[],
	loadMonth: MonthLoader,
	{ owner, state, sender, notice, standoutBoard, selected, views }: Started,
	marked: { index: SiteIndex; papers: MarkedPaper[] },
	wordsFiles: ReadonlyMap<string, string>,
	loadSearch: () => Promise<SearchEntry[] | null>,
	setRefresh: SetRefresh,
): Drawn {
	const header = document.getElementById("freshness");
	if (header === null) throw new Error("index.html has no #freshness");
	const heatmap = document.getElementById("heatmap");
	if (owner === null && heatmap !== null) heatmap.remove();

	const checked = checkDigests(lines);
	const skipped: Skipped[] = checked.skipped;
	let warning: HTMLElement | null = null;
	if (skipped.length) warning = skippedWarning(skipped);
	const days = mergeDays(checked.lines);
	const newest = days[0];
	if (newest === undefined) {
		if (warning) header.append(warning);
		narrowPage();
		main.append(el("p", { class: "empty" }, "No digests yet"));
		views.showOpening();
		return ALL_DRAWN;
	}

	const today = jakartaToday(new Date());
	const progressLine = drawHeader(header, days, today, owner !== null, warning);

	const model: PageModel = {
		newest: newest,
		newestSection: el(
			"section",
			{ class: "day", "data-date": newest.date },
			el("h2", null, dayLabel(newest.date)),
		),
		newestDate: newest.date,
		today: today,
		olderPairs: [],
		header: header,
		skipped: skipped,
		warning: warning,
	};

	const saved = owner ?? emptyState();
	const readState: ReadState = saved.read;
	const toggleViews: (() => void)[] = [];
	const board = createCommentBoard(saved.comments, sender, notice, () =>
		refreshState(),
	);
	let searching: ReturnType<typeof startSearch> | null = null;
	let feedViewNow: FeedView = "papers";
	const tagBoard = createTagBoard(saved.tags, sender, notice, () =>
		searching?.search.refresh(),
	);
	const feedbackBoard = createFeedbackBoard(saved.feedback, sender, notice);
	const takeawayBoard = createTakeawayBoard(saved.takeaways, sender, notice);
	const redraw = () => {
		for (const showPressed of toggleViews) showPressed();
		searching?.search.refresh();
		// Unread counts would mislead
		if (owner !== null && !state.missing) {
			if (progressLine !== null)
				drawProgress(progressLine, newest.entries, readState);
			const barLine = document.querySelector<HTMLElement>(
				".phone-bar__progress",
			);
			if (barLine === null) throw new Error("index.html has no bar line");
			drawBarProgress(barLine, newest.entries, readState);
			const heat = heatmapData(model);
			drawHeatmap(heatmap, heat, readState, today, openHeatmapDay);
			drawHeatStrip(
				document.getElementById("heat-strip"),
				heat,
				readState,
				today,
				openHeatmapDay,
			);
			drawShelf();
			showBadge(unreadToday(days, readState, today)).catch((error) =>
				console.error("The app badge failed:", error),
			);
		}
	};
	if (owner !== null) hideCaptionOnEscape(heatmap);

	// Paper clears To read
	const readBoard = createReadBoard(
		readState,
		sender,
		notice,
		(id) => {
			const mark = readState[id];
			if (mark && mark.depth === "paper") tagBoard.clear(id, "toRead");
			redraw();
		},
		redraw,
	);
	let controls: EntryControls | null = null;
	if (owner !== null) {
		controls = {
			readState: readState,
			onReadChange: (entry, depth) => readBoard.press(entry.id, depth),
			toggleViews: toggleViews,
			board: board,
			tagBoard: tagBoard,
			feedbackBoard: feedbackBoard,
			standoutBoard: standoutBoard,
			takeawayBoard: takeawayBoard,
		};
	}
	const publicMarks = new Set(marked.papers.map((paper) => paper.entry.id));
	const adHocIds = new Set<string>();
	const dayEntries = (day: Day, typesetting: Typesetting) =>
		contentsGroups(day.entries)
			.flatMap((group) => group.entries)
			.map((entry) => {
				if (entry.ad_hoc === true) adHocIds.add(entry.id);
				const article = renderEntry(entry, controls, typesetting);
				showSubjects(article, searching?.subjects() ?? []);
				if (owner === null && publicMarks.has(entry.id)) markKicker(article);
				return article;
			});
	const {
		drawDays,
		fillMonth,
		drawLater,
		showDayError,
		bringFirst,
		loadMonths,
	} = createMonths(model, {
		loadMonth: loadMonth,
		dayEntries: dayEntries,
		drawComments: (details) => board.drawIn(details),
		collectContents: () => tracker.collect(),
		countDays: (pairs) => countShownDays(pairs),
		redraw: redraw,
		refilter: () => searching?.filter.refresh(),
		filterDay: (pair) => searching?.filter.filterDay(pair),
	});

	// Rest of the month draws after the first paint
	const laterDays: IndexDay[] = days.slice(FIRST_DAYS).map((day) => ({
		date: day.date,
		month: day.date.slice(0, 7),
		entries: day.entries.map((entry) => ({ id: entry.id, type: entry.type })),
	}));
	laterDays.push(...unloadedDays);
	drawDays(main, days.slice(0, FIRST_DAYS), laterDays);

	const { drawShelf } = createShelf(model, {
		laterDays: laterDays,
		readState: readState,
		loadMonth: loadMonth,
		fillMonth: fillMonth,
	});

	const startComments = () => {
		try {
			board.start();
		} catch (error) {
			console.error("Comments not shown:", error);
			header.append(status("danger", "Couldn't show comments"));
		}
	};
	if (owner !== null && !state.missing) startComments();

	const page = document.getElementById("page");
	if (page === null) throw new Error("index.html has no #page");
	const unread = status("warning", STATE_FAILED);
	const retry = el(
		"button",
		{ type: "button", class: "comment-action" },
		"Try again",
	);
	const retrying = el("div", { class: "comment__actions" }, retry);
	if (state.missing || (owner === null && isOwnerPage())) {
		header.append(unread);
		announce(STATE_FAILED, "quiet", NOTICE_MS);
	}
	// Owner's controls wait, hidden
	if (state.missing) {
		page.classList.add("page--stateless");
		header.append(retrying);
		retry.addEventListener("click", () => {
			refreshState()
				.then((read) => {
					if (!read) announce(STATE_FAILED, "quiet", NOTICE_MS);
				})
				.catch((error) => console.error("The state not shown:", error));
		});
	}

	function showState(fresh: OwnerData) {
		readBoard.replace(fresh.read);
		tagBoard.replace(fresh.tags);
		feedbackBoard.replace(fresh.feedback);
		takeawayBoard.replace(fresh.takeaways);
		standoutBoard.replace(fresh.standouts);
		board.replace(fresh.comments);
		redraw();
	}
	function applyState(fresh: OwnerData) {
		if (!state.missing) {
			showState(fresh);
			return;
		}
		holdingPlace(main, barBottom(), () => {
			state.missing = false;
			page?.classList.remove("page--stateless");
			unread.remove();
			retrying.remove();
			startComments();
			showState(fresh);
		});
	}
	const refreshState = createStateRefresh(sender, applyState);

	if (owner !== null)
		askBeforeLeaving([
			board.holdsUnsaved,
			takeawayBoard.holdsUnsaved,
			standoutBoard.holdsUnsaved,
			selected.holdsTyped,
		]);
	const afterFilter = () => {
		tracker.update();
		board.placeAll();
	};
	let shownView: View = "papers";
	const readLogs = logsReader();
	// Topics and venues come later
	let detailsLoading = true;
	let searchEntries: SearchEntry[] = [];
	const entryOfId = new Map<string, SearchEntry>();
	const entriesOfView: Record<FeedView, SearchEntry[]> = {
		papers: [],
		news: [],
	};
	const setSearchEntries = (entries: SearchEntry[]) => {
		searchEntries = entries;
		for (const entry of entries) entryOfId.set(entry.id, entry);
		for (const view of ["papers", "news"] as const) {
			entriesOfView[view] = entries.filter(
				(entry) => feedViewOf(entry) === view,
			);
		}
	};
	setSearchEntries(searchEntriesOf(marked.index));
	const countShownDays = (pairs = model.olderPairs) =>
		countDays(contents, newest, pairs, feedViewNow);
	const holding = (id: string): FeedView | null => {
		const entry = entryOfId.get(id);
		return entry === undefined ? null : feedViewOf(entry);
	};
	const showView = (view: View) => {
		shownView = view;
		if (view === "selected") selected.draw();
		else if (isFeedView(view)) {
			feedViewNow = view;
			searching?.search.rescope();
			redraw();
			countShownDays();
			afterFilter();
		} else readLogs();
	};

	const contents = renderContents(newest, model.olderPairs, bringFirst);
	countShownDays();
	const tracker = trackCurrent(contents);
	const phoneBar = document.querySelector<HTMLElement>(".phone-bar");
	if (phoneBar === null) throw new Error("index.html has no .phone-bar");
	startPhoneGestures({
		main: main,
		bar: phoneBar,
		contents: contents,
		sheet: board.sheet,
		sheetHandle: board.sheetHandle,
		dismissSheet: board.dismissSheet,
		extraSheets: [
			{
				sheet: takeawayBoard.sheet,
				handle: takeawayBoard.sheetHandle,
				dismiss: takeawayBoard.dismissSheet,
			},
		],
	});

	searching = startSearch(main, model, contents, afterFilter, {
		entries: () => entriesOfView[feedViewNow],
		marksOf:
			owner === null
				? null
				: (id) => ({
						// Legacy "read" means abstract
						read:
							readState[id] === undefined
								? "unread"
								: readState[id].depth === "paper"
									? "paper"
									: "abstract",
						tags: tagBoard.labelsOf(id),
						adHoc: adHocIds.has(id),
						...notesOfThreads(board.threadsOf(id)),
					}),
		loadMonths: loadMonths,
		loading: () => detailsLoading,
	});
	const { search, isShown } = searching;

	async function openHeatmapDay(date: string) {
		if (shownView === "logs") views.show("papers");
		const dayShown = searchEntries.some(
			(entry) => entry.date === date && searching?.isShown(entry.id),
		);
		if (!dayShown) searching?.search.showDay(date);
		const pair = model.olderPairs.find((older) => older.day.date === date);
		if (pair !== undefined) {
			pair.details.open = true;
			pair.details.scrollIntoView({ block: "start" });
		} else if (date === model.newestDate)
			model.newestSection.scrollIntoView({ block: "start" });
	}

	views.connect(holding, showView);
	listenForShortcuts({
		views: views.keys,
		highlight: board.highlightSelection,
		comment: board.commentOnSelection,
	});
	const permalinks = createPermalinks(model, {
		loadMonth: loadMonth,
		isShown: isShown,
		showDay: (date) => search.showDay(date),
		fillMonth: fillMonth,
		showDayError: showDayError,
		openComments: board.openComments,
	});
	permalinks.start();
	const isBusy = () =>
		holdsUnsavedText() ||
		board.answering() ||
		// Any writing box open
		document.querySelector(".comment-editor") !== null;
	if (owner !== null) {
		refreshOnReturn(refreshState);
		const indexed = new Set(
			marked.index.days.flatMap((day) => day.entries.map((entry) => entry.id)),
		);
		const openReplied = async (entryId: string) => {
			try {
				await refreshState();
			} catch (error) {
				console.error("The saved state not shown:", error);
			}
			if (indexed.has(entryId)) permalinks.openThread(entryId);
			else if (isBusy())
				ownerNotice("Claude replied on a newer paper. Reload to see it.");
			else permalinks.loadThread(entryId);
		};
		onThreadRequest((entryId) => {
			holdNewDay();
			void openReplied(entryId);
		});
	}
	loadNewDayOnReturn(newestDayOf(marked.index), isBusy);
	startStudy(main, wordsFiles, readSiteFile);
	redraw();
	startReadingPlace(main, setRefresh, () => shownView);
	async function takeSearch() {
		const entries = await loadSearch();
		if (entries !== null) setSearchEntries(entries);
		detailsLoading = false;
		search.arrived();
	}
	const rest = drawLater().catch((error) =>
		console.error("The rest of the month not drawn:", error),
	);
	const searched = takeSearch().catch((error) =>
		console.error("Search not filled:", error),
	);
	return { allDrawn: Promise.all([rest, searched]).then(() => undefined) };
}
