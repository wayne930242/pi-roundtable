import { installStyle } from "../lib/lazy-style.ts";
import { translate as t } from "../lib/messages.ts";
import css from "../styles/webhook-destination.css" with { type: "text" };
import { Badge } from "./states.tsx";

/** IDs are stable within a kind and owner scope. Names need not be unique. */
export interface HookEntry {
	id: string;
	name: string;
}
export interface HookTask extends HookEntry {
	state: "active" | "completed" | "archived";
}
export type HookDestination =
	| { kind: "entry"; entry: HookEntry; createTask: boolean }
	| { kind: "task"; task: HookTask };

/** Only identity and policy cross the save boundary, never a task status or a start flag. */
export type HookSelection =
	| { kind: "entry"; entryId: string; createTask: boolean; takeOver?: true }
	| { kind: "task"; taskId: string };

/** A filtered picker, single row or context panel cannot tell which other recipients share a name. */
export const recipientLabel = ({ id, name }: HookEntry) => `${id} · ${name}`;

export function entryLabeler(entries: readonly HookEntry[]) {
	const first = new Map<string, string>();
	const duplicate = new Set<string>();
	for (const { id, name } of entries) {
		if (first.has(name) && first.get(name) !== id) duplicate.add(name);
		else first.set(name, id);
	}
	return (entry: HookEntry) =>
		entry.name.length > 24 || duplicate.has(entry.name)
			? recipientLabel(entry)
			: entry.name;
}

export function installDestinationStyle() {
	installStyle("webhook-destination", css);
}

export function TaskStatus({ task }: { task: HookTask }) {
	if (task.state === "active") return null;
	return task.state === "archived" ? (
		<Badge tone="warn">{t("Archived")}</Badge>
	) : (
		<Badge tone="busy">{t("Completed")}</Badge>
	);
}

export function EntryPolicy({ createTask }: { createTask: boolean }) {
	return (
		<span className="meta">
			{createTask
				? t("Create one task per notification without starting it")
				: t("Report only, without creating a task")}
		</span>
	);
}

export function WebhookRecipient({
	destination,
}: {
	destination: HookDestination;
}) {
	installDestinationStyle();
	return (
		<div className="hook-recipient">
			{destination.kind === "entry" ? (
				<>
					<strong>
						{t("Fixed entry: {name}", {
							name: recipientLabel(destination.entry),
						})}
					</strong>
					<EntryPolicy createTask={destination.createTask} />
				</>
			) : (
				<>
					<strong>{t("Destination: existing task")}</strong>
					<span>{recipientLabel(destination.task)}</span>
					<TaskStatus task={destination.task} />
					{destination.task.state !== "active" && (
						<span className="meta">
							{t(
								"The original task reopens for its lead knight when a notification arrives.",
							)}
						</span>
					)}
				</>
			)}
		</div>
	);
}
