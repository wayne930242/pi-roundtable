import { useEffect, useState } from "react";
import type { TaskDetailView, TaskTodoView } from "../../src/api-types.ts";
import { ApiFailure, api, taskRequest } from "../lib/api.ts";
import { store, useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { keepDraft } from "../lib/drafts.ts";
import { frameListeners } from "../lib/frame-taps.ts";
import { useLive } from "../lib/live.ts";
import { useCharacterStyle } from "../lib/look.ts";
import { translate as t } from "../lib/messages.ts";
import { listedCoordinator } from "../lib/primary-chat.ts";
import { hrefFor } from "../lib/router.ts";
import { sameLink, taskPath } from "../lib/task-board-model.ts";
import type { TaskAgent } from "../lib/task-workspace.ts";
import { hasStandingBoard, todoPath } from "../lib/todo-board.ts";
import {
	taskMemory,
	useWorkVisit,
	type WorkSource,
	workHref,
} from "../lib/work-return.ts";
import {
	checkedPage,
	type SegmentPage,
	segmentKey,
	segmentRead,
} from "../lib/work-segment.ts";
import { PANE_LABELS } from "../pages/more.tsx";
import { Character } from "./character.tsx";
import { Icon } from "./icons.tsx";

interface Destination {
	label: string;
	href: string;
	agent?: TaskAgent;
}

/** The label is private, too. Read it from the current grant, never a previous render of the board. */
function useTaskDestination(source: WorkSource | undefined) {
	const visit = useWorkVisit();
	const memory = visit?.memory;
	const { version } = useLive();
	const { owner, connects } = useSelector((state) => ({
		owner: state.connection === "open" ? state.principal?.id : undefined,
		connects: state.connects,
	}));
	const [revision, refresh] = useState(0);
	const [held, setHeld] = useState<{
		source: WorkSource;
		connects: number;
		revision: number;
		target?: Destination;
	}>();
	useEffect(() => {
		if (
			source?.pane !== "segment" &&
			(source?.pane !== "tasks" || !source.taskId)
		)
			return;
		const change = (frame: { type: string }) => {
			if (frame.type === "task_status_changed" || frame.type === "changed")
				refresh((n) => n + 1);
		};
		frameListeners.add(change);
		return () => {
			frameListeners.delete(change);
		};
	}, [source]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: live changes invalidate the grant
	useEffect(() => {
		if (
			!owner ||
			!memory ||
			!source ||
			(source.pane !== "segment" && (source.pane !== "tasks" || !source.taskId))
		)
			return;
		const controller = new AbortController();
		const { signal } = controller;
		const read = async (): Promise<Destination> => {
			const href = workHref(source);
			if (source.pane === "segment") {
				const page = checkedPage(
					source.link,
					await taskRequest<SegmentPage>(owner, segmentRead(source.link), {
						signal,
					}),
				);
				const label =
					"displayName" in page
						? page.displayName
						: memory.board.titles.get(segmentKey(source.link));
				return { href, label: label || t("Archived") };
			}
			const task = await taskRequest<TaskDetailView>(
				owner,
				taskPath(source.taskId ?? ""),
				{ signal },
			);
			const session = source.session;
			if (
				task.id !== source.taskId ||
				(session && !task.sessions.some((link) => sameLink(session, link)))
			)
				throw new ApiFailure(t("Task unavailable."), undefined, 404);
			const todo = source.todo;
			if (todo?.id) {
				let row: TaskTodoView | undefined;
				try {
					if (todo.kind !== "standing" || hasStandingBoard(task))
						row = await taskRequest<TaskTodoView>(owner, todoPath(todo), {
							signal,
						});
				} catch (error) {
					if (!(error instanceof ApiFailure && error.status === 404))
						throw error;
				}
				// The task read succeeded. A missing item revokes its draft, not
				// the task, its siblings or the ability to stop a live turn later.
				if (row?.id !== todo.id) {
					if (live()) memory.board.todos.get(task.id)?.forgetDraft(todo.id);
					return { href: hrefFor("tasks"), label: t("Task board") };
				}
			}
			const name = session?.agent ?? task.assignee;
			return {
				href,
				label: task.title.trim() || t("Untitled task"),
				...(name && { agent: { name } }),
			};
		};
		const live = () =>
			!signal.aborted && store.getState().connects === connects;
		setHeld(undefined);
		read().then(
			(target) => {
				if (live()) setHeld({ source, connects, revision, target });
			},
			(error) => {
				if (!live()) return;
				if (error instanceof ApiFailure && error.status === 404)
					memory.forget(source);
				else if (
					error instanceof ApiFailure &&
					[401, 403].includes(error.status ?? 0)
				) {
					memory.board = taskMemory();
					memory.last = { pane: "" };
					memory.entries.clear();
				}
				setHeld(undefined);
			},
		);
		return () => controller.abort();
	}, [owner, memory, source, connects, revision, version]);
	if (
		owner &&
		held &&
		held.source === source &&
		held.connects === connects &&
		held.revision === revision
	)
		return held.target;
}

/** Dismissed threads and host rooms are resolved by direct address, not by a stale room cache. */
function useDirectDestination(source: WorkSource | undefined, fresh: boolean) {
	const config = useConfig();
	const { version } = useLive();
	const { connects, key, revision } = useSelector(
		(state) => ({
			connects: state.connects,
			revision: state.revision,
			key:
				source?.pane === "room" &&
				!state.order.includes(source.key) &&
				state.connection === "open" &&
				fresh
					? source.key
					: undefined,
		}),
		JSON.stringify([source, fresh]),
	);
	const [held, setHeld] = useState<{
		key: string;
		connects: number;
		revision: number;
		label: string;
	}>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: the live stream refreshes authorization
	useEffect(() => {
		if (!key) return;
		let active = true;
		async function labelFor(roomKey: string) {
			const kind = config.kinds?.find((item) =>
				roomKey.startsWith(`${config.app?.surface}:${item.kind}.`),
			);
			if (kind) {
				const { splitRoomKey, hostApi } = await import("../lib/host-api.ts");
				const where = splitRoomKey(roomKey);
				if (where)
					return (await hostApi.open(where.kind, where.id)).header.title;
			} else {
				const { room } = await api.room(roomKey);
				if (room.key === roomKey) return room.displayName || room.name;
			}
		}
		labelFor(key).then(
			(label) => {
				if (active && label) setHeld({ key, connects, revision, label });
			},
			(error) => {
				if (!active || store.getState().connects !== connects) return;
				if (
					error instanceof ApiFailure &&
					[401, 403, 404].includes(error.status ?? 0)
				)
					keepDraft(key, "");
				setHeld(undefined);
			},
		);
		return () => {
			active = false;
		};
	}, [config, key, connects, revision, version]);
	if (
		source &&
		held &&
		held.key === key &&
		held.connects === connects &&
		held.revision === revision
	)
		return { label: held.label, href: workHref(source) };
}

export function WorkBack({ board, fresh }: { board: boolean; fresh: boolean }) {
	const visit = useWorkVisit();
	const source = board ? undefined : visit?.source;
	const task = useTaskDestination(source);
	const direct = useDirectDestination(source, fresh);
	const { look } = useCharacterStyle();
	const room = useSelector(
		(state) => {
			if (state.connection !== "open" || !fresh) return;
			const key =
				source?.pane === "room" && state.order.includes(source.key)
					? source.key
					: listedCoordinator(state);
			return key ? state.rooms[key]?.view : undefined;
		},
		JSON.stringify([source, fresh]),
	);
	const back: Destination =
		board || (source?.pane === "tasks" && !source.taskId)
			? { label: t("Task board"), href: hrefFor("tasks") }
			: source?.pane === "more"
				? { label: t(PANE_LABELS.more), href: workHref(source) }
				: (task ??
					direct ?? {
						label: room?.displayName || room?.name || t("Home"),
						href:
							source?.pane === "room" && room?.key === source.key
								? workHref(source)
								: hrefFor(""),
						...(room && { agent: { name: room.name, spec: room.character } }),
					});
	return (
		<a
			className="back-link work-back"
			href={back.href}
			aria-label={t("Back to {name}", { name: back.label })}
		>
			<Icon name="back" size={18} />
			{back.agent && (
				<Character
					name={back.agent.name}
					spec={back.agent.spec}
					look={look}
					live={false}
					size={24}
				/>
			)}
			<span className="work-back-label">{back.label}</span>
		</a>
	);
}
