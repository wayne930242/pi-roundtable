import {
	createContext,
	useContext,
	useLayoutEffect,
	useMemo,
	useReducer,
} from "react";
import type { TaskSessionView } from "../../src/api-types.ts";
import type { NavItem } from "../app-chrome.tsx";
import type { StandingDraft } from "../components/standing-editor.tsx";
import { store, useSelector } from "./app-store.ts";
import {
	type CampaignMode,
	type CampaignSearch,
	campaignKey,
	type TodoLink,
	todoKey,
} from "./campaign-link.ts";
import { clearDrafts } from "./drafts.ts";
import { tabKey } from "./page-tab.ts";
import { fixedRoom } from "./primary-chat.ts";
import type { Place } from "./reading-place.ts";
import { hrefFor, type Route } from "./router.ts";
import { signal } from "./signal.ts";
import type { StandingWrite } from "./standing-proposal.ts";
import type { NewTaskWords } from "./task-creates.ts";
import type { FormWords, TaskForm } from "./task-forms.ts";
import type { Unread } from "./task-sent.ts";
import { targetKey } from "./task-view.ts";
import type { TaskTarget } from "./task-workspace.ts";
import type { TodoMemory } from "./todo-board.ts";
import { currentQuery } from "./where.ts";
import type { HandoffFields } from "./work-handoff.ts";
import { type SegmentLink, segmentKey } from "./work-segment.ts";

/** The roots that are one page of their own: another page can be opened from them and goes back there. */
const ROOT_PANES = ["", "pocket", "space", "more"] as const;
export type RootPane = (typeof ROOT_PANES)[number];

/** Only identifiers from an open work surface. Never interpret a URL as a return destination. */
export type WorkSource =
	| { pane: RootPane }
	| { pane: "room"; key: string; message?: number }
	| { pane: "segment"; link: SegmentLink }
	| {
			pane: "tasks";
			taskId?: string;
			fromHome?: true;
			campaigns?: true;
			/** Its overview, beside the conversation of it. */
			about?: true;
			todo?: TodoLink;
			session?: Pick<
				TaskSessionView,
				"taskId" | "assignmentVersion" | "conversationId" | "agent"
			>;
	  };

export function workHref(source: WorkSource) {
	if (source.pane === "room")
		return (
			hrefFor("room", source.key) +
			(source.message ? `?message=${source.message}` : "")
		);
	if (source.pane === "segment")
		return hrefFor("tasks", segmentKey(source.link, source.link.message));
	if (source.pane === "tasks")
		return hrefFor(
			"tasks",
			source.todo
				? todoKey(source.todo)
				: source.about && source.taskId
					? tabKey("about", source.taskId)
					: source.campaigns && source.taskId
						? campaignKey(source.taskId, source.session?.conversationId)
						: (source.session?.conversationId ??
							(source.taskId ? `task:${source.taskId}` : undefined)),
		);
	return hrefFor(source.pane);
}

export interface RoomPosition {
	top: number;
	first: number | undefined;
	anchor?: { id: string; offset: number };
}

export interface TaskDraft {
	text: string;
	status: "editing" | "sending" | "failed";
	/** A late allocation found newer text in the destination composer. */
	destination?: string;
	/** Keep the same submission after an ambiguous campaign receipt. */
	requestId?: string;
}

export function taskMemory() {
	return {
		drafts: new Map<string, TaskDraft>(),
		unread: new Set<Unread>(),
		todos: new Map<string, TodoMemory>(),
		standingDrafts: new Map<string, StandingDraft>(),
		standingWrites: new Map<string, StandingWrite>(),
		// An initiation key belongs to exactly one task and origin, including no origin.
		standingRetries: new Map<string, Map<string | undefined, string>>(),
		campaignSearch: new Map<string, CampaignSearch>(),
		campaignMode: new Map<string, CampaignMode>(),
		// Closing is irreversible. Keep only that fact, never a receipt or a grant.
		closedCampaigns: new Map<string, { agent: string; connects: number }>(),
		handoffs: new Map<string, HandoffFields>(),
		/** What was typed in the forms of a task, by its id. */
		forms: new Map<string, { [form in TaskForm]?: FormWords | undefined }>(),
		// New-task flows only. Never enumerate a source-bound draft in the chooser.
		newTasks: new Map<string, string | null>(),
		changed: signal(),
		choices: new Map<
			string,
			{
				assignmentVersion: number;
				target: TaskTarget;
				/** The task's newest conversation as this one was chosen: a newer one ends the choice. */
				newest?: string;
			}
		>(),
		/** The request that makes the task of a first message, by its flow, until the task is there. */
		firstRequests: new Map<string, string>(),
		create: false,
		search: false,
		homeCards: new Map<string, { taskId: string; conversationId: string }>(),
		bindings: new Map<string, string>(),
		segments: new Map<
			string,
			{
				top: number;
				first: number;
				last: number;
				hit?: number;
				latest: boolean;
			}
		>(),
		titles: new Map<string, string>(),
		folds: new Set<string>(),
		depth: new Map<string, number>(),
		unavailable: new Set<string>(),
		// Reauthorization unmasks a resource but must never revive earlier write chains.
		revocations: new Map<string, symbol>(),
		focus: "",
		query: "",
		expanded: false,
		index: 0,
		position: new Map<string, number>(),
		/** Where a conversation that is not at its end was left: the first row in view, and how far from the top. */
		places: new Map<string, Place>(),
		/** What a new task's sheet holds until the task is there. */
		newTask: undefined as NewTaskWords | undefined,
	};
}

type Board = ReturnType<typeof taskMemory>;

/** A revoked direct read wins over a concurrent, potentially older index page. */
export function setAvailability(board: Board, key: string, available: boolean) {
	if (available && !board.unavailable.has(key)) return;
	board.unavailable = new Set(board.unavailable);
	if (available) board.unavailable.delete(key);
	else {
		board.unavailable.add(key);
		// In-flight list snapshots keep the tokens from when their first read began.
		board.revocations = new Map(board.revocations).set(key, Symbol());
		for (const sent of board.unread)
			if (key === targetKey(sent.link) || key === `task:${sent.link.taskId}`)
				board.unread.delete(sent);
		board.position.delete(key);
		board.places.delete(key);
		board.titles.delete(key);
		board.segments.delete(key);
		board.drafts.delete(key);
		board.campaignMode.delete(key);
		board.closedCampaigns.delete(key);
		if (key.startsWith("{")) {
			const target = JSON.parse(key);
			board.todos.get(target.taskId)?.revokeCampaign();
			for (const mode of ["followup", "again"])
				board.drafts.delete(JSON.stringify({ ...target, mode }));
		}
		board.handoffs.delete(key);
		if (key.startsWith("task:")) {
			const id = key.slice(5);
			for (const [marker, card] of board.homeCards)
				if (card.taskId === id) board.homeCards.delete(marker);
			board.choices.delete(id);
			board.forms.delete(id);
			board.standingWrites.delete(id);
			board.standingRetries.delete(key);
			for (const [key, draft] of board.standingDrafts)
				if (draft.request.taskId === id) board.standingDrafts.delete(key);
			board.campaignSearch.delete(id);
			board.todos.delete(id);
			for (const target of board.closedCampaigns.keys())
				if (JSON.parse(target).taskId === id)
					board.closedCampaigns.delete(target);
			for (const target of board.campaignMode.keys())
				if (JSON.parse(target).taskId === id) board.campaignMode.delete(target);
			for (const draft of board.handoffs.keys()) {
				if (draft.startsWith("{") && JSON.parse(draft).taskId === id)
					board.handoffs.delete(draft);
			}
			for (const draft of board.drafts.keys()) {
				// Linked drafts use targetOf(); unlinked drafts use [task, assignment].
				if (draft.startsWith("segment:")) continue;
				const target = JSON.parse(draft);
				if ((Array.isArray(target) ? target[0] : target.taskId) === id)
					board.drafts.delete(draft);
			}
		}
	}
	board.changed.emit();
}

function destinationKey(source: WorkSource) {
	if (source.pane === "segment") return segmentKey(source.link);
	if (source.pane === "tasks" && source.taskId) return `task:${source.taskId}`;
}

class WorkMemory {
	forget(source: WorkSource) {
		const key = destinationKey(source);
		if (!key) return;
		if (destinationKey(this.last) === key) this.last = { pane: "" };
		for (const [marker, visit] of this.entries) {
			if (destinationKey(visit) === key) this.entries.delete(marker);
		}
		setAvailability(this.board, key, false);
	}
	constructor(
		readonly owner: string,
		readonly generation: number,
	) {}
	shared = false;
	readonly entries = new Map<string, WorkSource>();
	readonly positions = new Map<string, RoomPosition>();
	board = taskMemory();
	last: WorkSource = { pane: "" };
	/** The page beside the tasks that was open last: a task opened from it goes back to it. */
	before: Route | undefined;
	/** The same for each step of the browser's history, which its Back and Forward return to. */
	readonly origins = new Map<string, Route>();
	/** Nothing was open yet: a page opened now came from its address. */
	fresh = true;
}

export interface WorkVisit {
	items?: readonly NavItem[];
	fromHome?: string;
	/** The page this task was opened from, where that is not the list of tasks. */
	from?: Route | undefined;
	memory: WorkMemory;
	source: WorkSource;
	shared: boolean;
	routeKey?: string;
}
export const WorkContext = createContext<WorkVisit | undefined>(undefined);
export const useWorkVisit = () => useContext(WorkContext);

/** A task goes back to a root, to a conversation that is one, or to a note, but not to a note opened from a task. */
function opensTasks(route: Route, { source }: WorkVisit): Route | undefined {
	const { pane, key } = route;
	if (pane === "room")
		return key && fixedRoom(store.getState(), key) ? route : undefined;
	if (!ROOT_PANES.some((root) => root === pane)) return;
	const loops = source.pane === "tasks" || source.pane === "segment";
	return key === undefined || pane === "space" || (pane === "pocket" && !loops)
		? route
		: undefined;
}

function openVisit(memory: WorkMemory, route: Route): WorkVisit {
	if (route.pane === "tasks") {
		const prior = memory.last;
		const session = memory.shared && prior.pane === "tasks" && prior.session;
		const card = memory.board.homeCards.get(window.history.state?.rtCard);
		const fromHome =
			card && route.key === card.conversationId
				? card.taskId
				: session &&
						prior.pane === "tasks" &&
						prior.fromHome &&
						route.key === session.conversationId
					? session.taskId
					: undefined;
		return {
			fromHome,
			from:
				route.key === undefined
					? undefined
					: (memory.origins.get(window.history.state?.rtFrom) ?? memory.before),
			memory,
			source: { pane: "tasks" },
			shared: false,
			...(session &&
				route.key === `task:${session.taskId}` && {
					routeKey: session.conversationId,
				}),
		};
	}
	if (route.pane === "room" && route.key) {
		const message = Number(currentQuery().get("message"));
		return {
			memory,
			shared: false,
			source: {
				pane: "room",
				key: route.key,
				...(Number.isSafeInteger(message) && message > 0 && { message }),
			},
		};
	}
	const root = ROOT_PANES.find((pane) => pane === route.pane);
	// A note is a page over the place it was opened from; from its own address that is the wall.
	const note = root === "pocket" && route.key !== undefined;
	const home: WorkSource = { pane: note ? "pocket" : "" };
	if (root !== undefined && !note)
		return { memory, shared: false, source: { pane: root } };
	// A Back/Forward traversal can enter the same file from two different conversations.
	// After a reload or login the opaque marker no longer resolves, just like a bookmark.
	const marker = window.history.state?.rtWork;
	const source = marker
		? (memory.entries.get(marker) ?? home)
		: memory.fresh
			? home
			: memory.last;
	return { memory, shared: true, source };
}

export function useWorkNavigation(
	enabled: boolean,
	route: Route,
	legacy = false,
) {
	const owner = useSelector(
		(state) => (enabled ? state.principal?.id : undefined),
		String(enabled),
	);
	const [generation, reset] = useReducer((value: number) => value + 1, 0);
	const memory = useMemo(
		() => (owner ? new WorkMemory(owner, generation) : undefined),
		[owner, generation],
	);
	const visit = useMemo(
		() => memory && openVisit(memory, route),
		[memory, route],
	);
	useLayoutEffect(() => {
		if (!visit) return;
		const { memory, source } = visit;
		memory.fresh = false;
		memory.before =
			route.pane === "tasks" ? visit.from : opensTasks(route, visit);
		if (visit.from && !memory.origins.has(window.history.state?.rtFrom)) {
			const step = crypto.randomUUID();
			memory.origins.set(step, visit.from);
			window.history.replaceState(
				{ ...window.history.state, rtFrom: step },
				"",
			);
		}
		// The board registers the resolved session in its child layout effect.
		if (visit.shared || source.pane !== "tasks") memory.last = source;
		memory.shared = visit.shared;
		if (!visit.shared) return;
		const prior = window.history.state;
		const marker =
			prior?.rtWork ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
		memory.entries.set(marker, source);
		if (!prior?.rtWork)
			window.history.replaceState({ ...prior, rtWork: marker }, "");
	}, [visit, route]);
	// Clear the room composer's non-React cache before another viewer can mount it.
	useLayoutEffect(() => {
		if (!owner) return;
		return store.subscribe(() => {
			const state = store.getState();
			if (
				state.principal?.id !== owner ||
				state.forbidden ||
				state.gate?.length
			) {
				clearDrafts();
				reset();
			}
		});
	}, [owner]);
	// Recheck the listing for each owner, and with legacy navigation before a room mounts
	// again. A reconnect in the open chat does not replace its DOM (or move the reader).
	const shared = legacy && visit?.shared;
	const listing = useMemo(() => memory && { memory, shared }, [memory, shared]);
	const current = useMemo(
		() => visit && { ...visit, listing },
		[visit, listing],
	);
	// Keep the owner's board memory across visits, but leave ordinary rooms and their
	// switchers on the configured list. A file opened from the board still returns there.
	if (
		legacy &&
		route.pane !== "tasks" &&
		!(
			visit?.shared &&
			(visit.source.pane === "tasks" || visit.source.pane === "segment")
		)
	)
		return undefined;
	return current;
}
