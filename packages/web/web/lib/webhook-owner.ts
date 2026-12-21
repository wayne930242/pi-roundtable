import { useContext, useEffect, useState } from "react";
import type { TasksView } from "../../src/api-types.ts";
import type {
	CreatedWebhookView,
	TaskWebhooksView,
	WebhookOverviewView,
	WebhookView,
} from "../../src/webhooks/types.ts";
import type { DeliveredHook } from "../components/webhook-panel.tsx";
import type {
	HookDestination,
	HookSelection,
	HookTask,
} from "../components/webhook-recipient.tsx";
import { ApiFailure, messageOf, taskRequest } from "./api.ts";
import { store, useSelector } from "./app-store.ts";
import { ConfigContext } from "./config.ts";
import { useLive } from "./live.ts";
import { translate as t } from "./messages.ts";
import { signal } from "./signal.ts";
import { taskPath } from "./task-board-model.ts";

export interface HookScope {
	owner: string;
	connects: number;
	workspace: string;
}
export function useHookWorkspace() {
	const config = useContext(ConfigContext);
	return JSON.stringify([
		config?.app?.surface,
		config?.mountPath,
		config?.panes.includes("webhooks"),
	]);
}
export function useHookScope() {
	const workspace = useHookWorkspace();
	return useSelector(
		(state) =>
			state.connection === "open" &&
			!state.forbidden &&
			!state.gate?.length &&
			state.principal
				? { owner: state.principal.id, connects: state.connects, workspace }
				: undefined,
		workspace,
	);
}
export function currentScope(scope: HookScope) {
	const state = store.getState();
	return (
		state.connection === "open" &&
		!state.forbidden &&
		!state.gate?.length &&
		state.principal?.id === scope.owner &&
		state.connects === scope.connects
	);
}
/** Owner-pinned reads and writes can also answer 404 when the browser login changed. */
export function hookAccessDenied(error: unknown) {
	return (
		error instanceof ApiFailure && [401, 403, 404].includes(error.status ?? 0)
	);
}
const changed = signal();
let revision = 0;
export function reloadHooks() {
	revision++;
	changed.emit();
}
export function useHookRead<T>(
	scope: HookScope,
	key: string,
	read: (signal: AbortSignal) => Promise<T>,
) {
	const rev = changed.use(() => revision);
	const { version } = useLive();
	const [snapshot, setSnapshot] = useState<{
		key: string;
		data?: T;
		error?: string;
	}>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: key describes the entire read, scope is stable per connection
	useEffect(() => {
		const controller = new AbortController();
		const current = () => !controller.signal.aborted && currentScope(scope);
		read(controller.signal).then(
			(data) => {
				if (current()) setSnapshot({ key, data });
			},
			(error) => {
				if (current()) setSnapshot({ key, error: messageOf(error) });
			},
		);
		return () => controller.abort();
	}, [key, scope, rev, version]);
	return snapshot?.key === key
		? snapshot
		: { data: undefined, error: undefined };
}

function path(target: HookDestination) {
	return target.kind === "entry"
		? `agents/${encodeURIComponent(target.entry.id)}/webhooks`
		: `${taskPath(target.task.id)}/webhooks`;
}
export async function listTarget(
	scope: HookScope,
	target: HookDestination,
	signal: AbortSignal,
) {
	const { webhooks } = await taskRequest<TaskWebhooksView>(
		scope.owner,
		path(target),
		{ signal },
	);
	return webhooks.map(
		(hook): DeliveredHook => ({
			hook,
			destination:
				target.kind === "task"
					? target
					: { ...target, createTask: hook.createTask === true },
		}),
	);
}
export async function taskChoices(
	scope: HookScope,
	query: string,
	cursor: string,
	signal: AbortSignal,
) {
	const params = new URLSearchParams({ limit: "10", query });
	if (cursor) params.set("cursor", cursor);
	const page = await taskRequest<TasksView>(scope.owner, `tasks?${params}`, {
		signal,
	});
	return {
		cursor: page.more ? page.cursor : undefined,
		tasks: page.tasks.map(
			(task): HookTask => ({
				id: task.id,
				name: task.title.trim() || t("Untitled task"),
				state: task.status === "open" ? "active" : task.status,
			}),
		),
	};
}
export async function listPage(
	scope: HookScope,
	query: string,
	cursor: string,
	signal: AbortSignal,
) {
	const [shared, page] = await Promise.all([
		taskRequest<{ webhooks: WebhookOverviewView[] }>(scope.owner, "webhooks", {
			signal,
		}),
		taskChoices(scope, query, cursor, signal),
	]);
	const rows: DeliveredHook[] = [];
	const rooms: WebhookOverviewView[] = [];
	for (const hook of shared.webhooks) {
		if (hook.createTask === undefined) rooms.push(hook);
		else if (
			[hook.agent, hook.agentDisplayName, hook.name].some((s) =>
				s.toLowerCase().includes(query.toLowerCase()),
			)
		)
			rows.push({
				hook,
				destination: {
					kind: "entry",
					entry: { id: hook.agent, name: hook.agentDisplayName },
					createTask: hook.createTask,
				},
			});
	}
	// Only the readable task page supplies IDs. Check the source grant again per target;
	// don't render even a title if its source disappeared after the page was read.
	for (let offset = 0; offset < page.tasks.length; offset += 3) {
		if (!currentScope(scope) || signal.aborted)
			throw new Error(t("Task unavailable."));
		const batch = await Promise.all(
			page.tasks.slice(offset, offset + 3).map(async (task) => {
				try {
					return await listTarget(scope, { kind: "task", task }, signal);
				} catch (error) {
					if (error instanceof ApiFailure && error.status === 404) return [];
					throw error;
				}
			}),
		);
		rows.push(...batch.flat());
	}
	return { rows, rooms, cursor: page.cursor };
}

export interface NewHook {
	name: string;
	expiresInMinutes?: number;
	once?: boolean;
}
export function sameDestination(
	initial: HookDestination,
	selection: HookSelection,
) {
	return initial.kind === "entry"
		? selection.kind === "entry" && selection.entryId === initial.entry.id
		: selection.kind === "task" && selection.taskId === initial.task.id;
}
function replacement(hook: WebhookView): NewHook {
	const options = { name: hook.name, once: hook.once };
	if (!hook.expiresAt) return options;
	const expiresInMinutes = Math.floor(
		(Date.parse(hook.expiresAt) - Date.now()) / 60_000,
	);
	if (!(expiresInMinutes >= 1))
		throw new Error(
			t("This webhook is about to expire. Create a new webhook instead."),
		);
	return { ...options, expiresInMinutes };
}
export function hookPath(selection: HookSelection) {
	return selection.kind === "task"
		? `${taskPath(selection.taskId)}/webhooks`
		: `agents/${encodeURIComponent(selection.entryId)}/webhooks`;
}
export function saveDestination(
	scope: HookScope,
	selection: HookSelection,
	source: DeliveredHook | NewHook,
) {
	if (!currentScope(scope)) throw new Error(t("Task unavailable."));
	if ("hook" in source && sameDestination(source.destination, selection)) {
		if (selection.kind === "task") return;
		if (
			source.hook.taskRecipient &&
			!source.hook.taskRecipient.isMe &&
			selection.createTask &&
			!selection.takeOver
		)
			return;
		return taskRequest<void>(
			scope.owner,
			`${path(source.destination)}/${encodeURIComponent(source.hook.id)}`,
			{
				method: "PATCH",
				body: JSON.stringify({
					createTask: selection.createTask,
					...(selection.takeOver && { takeOver: true }),
				}),
			},
		);
	}
	const input = "hook" in source ? replacement(source.hook) : source;
	return taskRequest<CreatedWebhookView>(scope.owner, hookPath(selection), {
		method: "POST",
		body: JSON.stringify({
			...input,
			...(selection.kind === "entry" && { createTask: selection.createTask }),
		}),
	});
}
export function revokeDestination(scope: HookScope, row: DeliveredHook) {
	if (!currentScope(scope)) throw new Error(t("Task unavailable."));
	return taskRequest<void>(
		scope.owner,
		`${path(row.destination)}/${encodeURIComponent(row.hook.id)}`,
		{ method: "DELETE" },
	);
}
