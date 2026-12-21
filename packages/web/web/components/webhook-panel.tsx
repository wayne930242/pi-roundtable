import type { ReactNode } from "react";
import type { WebhookView } from "../../src/webhooks/types.ts";
import { translate as t } from "../lib/messages.ts";
import { Icon } from "./icons.tsx";
import { Empty } from "./states.tsx";
import { WebhookDetails } from "./webhook-parts.tsx";
import {
	EntryPolicy,
	type HookDestination,
	recipientLabel,
} from "./webhook-recipient.tsx";
import { leaveWebhookPanel, WebhookSheet } from "./webhook-sheet.tsx";

export interface DeliveredHook {
	hook: WebhookView;
	destination: HookDestination;
}
interface PanelProps {
	owner: true;
	scope: string;
	anchor?: HTMLElement;
	status?: ReactNode;
	target: HookDestination;
	rows: readonly DeliveredHook[];
	onClose(): void;
	onEdit(row: DeliveredHook): void;
	onCreate(initial: HookDestination): void;
	onAll(): void;
}

/** The same ID can name both a task and a fixed entry. Revocation belongs to the global page. */
export function WebhookPanel(props: PanelProps | { owner: false }) {
	if (!props.owner) return null;
	const { target, rows, onEdit, onCreate, onAll, onClose } = props;
	const matches = rows.filter(({ destination }) =>
		target.kind === "entry"
			? destination.kind === "entry" && destination.entry.id === target.entry.id
			: destination.kind === "task" && destination.task.id === target.task.id,
	);
	const name = recipientLabel(
		target.kind === "entry" ? target.entry : target.task,
	);
	const title =
		target.kind === "entry"
			? t("Webhooks for {name}", { name })
			: `${target.task.name} · ${t("Webhooks for this task")}`;
	return (
		<WebhookSheet
			title={title}
			ariaLabel={
				target.kind === "task" ? `${title} · ${target.task.id}` : undefined
			}
			onClose={onClose}
		>
			<div
				className="hook-panel"
				key={props.scope}
				ref={(el) => {
					const sheet = el?.closest("dialog");
					const anchor = props.anchor;
					if (!sheet || !anchor) return;
					const position = () => {
						const rect = anchor.getBoundingClientRect();
						sheet.style.setProperty(
							"--hook-top",
							`${Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 320))}px`,
						);
						sheet.style.setProperty(
							"--hook-right",
							`${Math.max(12, Math.min(window.innerWidth - rect.right, window.innerWidth - 480))}px`,
						);
					};
					position();
					window.addEventListener("resize", position);
					return () => {
						window.removeEventListener("resize", position);
						sheet.style.removeProperty("--hook-top");
						sheet.style.removeProperty("--hook-right");
					};
				}}
			>
				{(target.kind === "task" || name.length > 24) && (
					<strong className="hook-identity">{name}</strong>
				)}
				<p className="meta">
					{target.kind === "entry"
						? t(
								"Fixed entries report by default. You can create a task for each notification instead.",
							)
						: t(
								"Notifications go to this conversation for the task's lead knight.",
							)}
				</p>
				{props.status ??
					(matches.length ? (
						<ul>
							{matches.map((row) => (
								<li key={row.hook.id}>
									<div>
										<WebhookDetails hook={row.hook} />
										{row.destination.kind === "entry" && (
											<EntryPolicy createTask={row.destination.createTask} />
										)}
									</div>
									<button
										type="button"
										className="secondary"
										onClick={() => onEdit(row)}
									>
										{t("Set destination")}
									</button>
								</li>
							))}
						</ul>
					) : (
						<Empty>{t("No webhooks yet.")}</Empty>
					))}
				<div className="actions">
					<button
						type="button"
						className="secondary"
						disabled={!!props.status}
						onClick={() =>
							onCreate(
								target.kind === "entry"
									? { ...target, createTask: false }
									: target,
							)
						}
					>
						<Icon name="plus" size={16} />
						{t("New webhook for this destination")}
					</button>
					<button
						type="button"
						className="secondary"
						onClick={() => leaveWebhookPanel(onAll)}
					>
						{t("All webhooks")}
						<Icon name="chevron" size={16} />
					</button>
				</div>
				<p className="meta">{t("To revoke a webhook, go to All webhooks.")}</p>
			</div>
		</WebhookSheet>
	);
}
