import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { WebhookOverviewView } from "../../src/webhooks/types.ts";
import { messageOf } from "../lib/api.ts";
import { useSelector } from "../lib/app-store.ts";
import { translate as t } from "../lib/messages.ts";
import { listedEntries } from "../lib/primary-chat.ts";
import { navigate } from "../lib/router.ts";
import { toast } from "../lib/toast.ts";
import {
	beginHookSave,
	type HookReturn,
	hookReturn,
} from "../lib/webhook-feedback.ts";
import {
	currentScope,
	type HookScope,
	hookPath,
	listPage,
	listTarget,
	reloadHooks,
	revokeDestination,
	saveDestination,
	taskChoices,
	useHookRead,
} from "../lib/webhook-owner.ts";
import { SearchField } from "./search-field.tsx";
import { Failure, Loading } from "./states.tsx";
import { holdOpen } from "./task-rule-sheet.tsx";
import { WebhookDestinationDialog } from "./webhook-destination.tsx";
import { WebhookDestinationList } from "./webhook-destination-list.tsx";
import { type DeliveredHook, WebhookPanel } from "./webhook-panel.tsx";
import {
	type HookDestination,
	type HookTask,
	recipientLabel,
} from "./webhook-recipient.tsx";
import { useWebhookForward, WebhookSheet } from "./webhook-sheet.tsx";

function ReadState({ error }: { error?: string }) {
	return error ? (
		<div>
			<Failure message={error} />
			<button type="button" onClick={reloadHooks}>
				{t("Try again")}
			</button>
		</div>
	) : (
		<Loading />
	);
}
function usePages() {
	const [query, setQuery] = useState("");
	const [pages, setPages] = useState<string[]>([]);
	const cursor = pages.at(-1) ?? "";
	return {
		key: JSON.stringify([query, cursor]),
		query,
		cursor,
		search: (value: string) => {
			setQuery(value);
			setPages([]);
		},
		controls: (next?: string) =>
			cursor || next ? (
				<div className="actions">
					{cursor && (
						<button
							type="button"
							className="secondary"
							onClick={() => setPages(pages.slice(0, -1))}
						>
							{t("Previous tasks")}
						</button>
					)}
					{next && (
						<button
							type="button"
							className="secondary"
							onClick={() => setPages([...pages, next])}
						>
							{t("Next tasks")}
						</button>
					)}
				</div>
			) : null,
	};
}

type Action =
	| { kind: "create" }
	| { kind: "edit" | "revoke"; id: string; target: string };
export function targetKey(d: HookDestination) {
	return d.kind === "task" ? `task:${d.task.id}` : `entry:${d.entry.id}`;
}
function actionFor(kind: "edit" | "revoke", row: DeliveredHook): Action {
	return { kind, id: row.hook.id, target: targetKey(row.destination) };
}

interface ManagementProps {
	scope: HookScope;
	target?: HookDestination;
	onClose?(): void;
	anchor?: HTMLElement;
	visible?: boolean;
	rooms?(rows: WebhookOverviewView[]): ReactNode;
}
export function WebhookManagement(props: ManagementProps) {
	const [action, setAction] = useState<Action>();
	const forward = useWebhookForward(action, setAction);
	if (props.visible === false) return null;
	return (
		<Content
			{...props}
			action={action}
			setAction={setAction}
			forward={forward}
		/>
	);
}
function Content(
	props: ManagementProps & {
		action?: Action;
		setAction(value?: Action): void;
		forward: ReturnType<typeof useWebhookForward<Action>>;
	},
) {
	const { scope, target, onClose, action, setAction, forward } = props;
	const pages = usePages();
	const { data, error } = useHookRead(
		scope,
		target ? targetKey(target) : pages.key,
		async (signal) =>
			target
				? {
						rows: await listTarget(scope, target, signal),
						cursor: undefined,
						rooms: [],
					}
				: listPage(scope, pages.query, pages.cursor, signal),
	);
	const close = () => setAction(undefined);
	const row =
		action && action.kind !== "create"
			? data?.rows.find(
					(row) =>
						row.hook.id === action.id &&
						targetKey(row.destination) === action.target,
				)
			: undefined;
	const create = () => setAction({ kind: "create" });
	const edit = (row: DeliveredHook) => setAction(actionFor("edit", row));
	return (
		<>
			{target && onClose ? (
				<WebhookPanel
					owner
					scope={scope.owner}
					anchor={props.anchor}
					target={target}
					rows={data?.rows ?? []}
					status={!data ? <ReadState error={error} /> : undefined}
					onEdit={edit}
					onCreate={create}
					onClose={onClose}
					onAll={() => navigate("webhooks")}
				/>
			) : (
				<section className="page stack" data-webhooks-page="">
					<SearchField
						label={t("Search entries or tasks")}
						value={pages.query}
						onChange={pages.search}
					/>
					{data ? (
						<>
							<WebhookDestinationList
								owner
								rows={data.rows}
								onCreate={create}
								onEdit={edit}
								onRevoke={(row) => setAction(actionFor("revoke", row))}
							/>
							{pages.controls(data.cursor)}
							{props.rooms?.(data.rooms)}
						</>
					) : (
						<ReadState error={error} />
					)}
				</section>
			)}
			{action && (
				<forward.Provider value={forward.value}>
					{action.kind !== "create" && !row ? (
						<WebhookSheet title={t("Webhooks")} onClose={close}>
							<ReadState
								error={
									error ?? (data ? t("There is no such webhook.") : undefined)
								}
							/>
						</WebhookSheet>
					) : action.kind === "revoke" && row ? (
						<Revoke scope={scope} row={row} onClose={close} />
					) : (
						<Edit scope={scope} row={row} target={target} onClose={close} />
					)}
				</forward.Provider>
			)}
		</>
	);
}

function Edit({
	scope,
	row,
	target,
	onClose,
}: {
	scope: HookScope;
	row?: DeliveredHook;
	target?: HookDestination;
	onClose(): void;
}) {
	const entries = useSelector(listedEntries).map(({ name, displayName }) => ({
		id: name,
		name: displayName || name,
	}));
	const pages = usePages();
	const { data, error } = useHookRead(scope, pages.key, (signal) =>
		taskChoices(scope, pages.query, pages.cursor, signal),
	);
	const initial = row?.destination ?? target;
	const tasks: HookTask[] = data?.tasks ?? [];
	const pinned =
		initial?.kind === "task" &&
		!pages.cursor &&
		!pages.query &&
		!tasks.some((t) => t.id === initial.task.id)
			? initial.task
			: undefined;
	const active = useRef(false);
	const focus = useRef<HookReturn>(undefined);
	const panel = target && targetKey(target);
	useLayoutEffect(() => {
		active.current = true;
		// Capture before showModal. A touch or Forward may not have focused a button.
		const container = document.querySelector(
			panel ? "dialog[open] .hook-panel" : ".hook-list",
		);
		const opener = document.activeElement;
		const create = container?.querySelector<HTMLElement>(".actions > button");
		focus.current ??= hookReturn(
			opener instanceof HTMLButtonElement && container?.contains(opener)
				? opener
				: null,
			panel
				? { panel, create: create ? new WeakRef(create) : undefined }
				: "page",
		);
		return () => {
			active.current = false;
		};
	}, [panel]);
	return (
		<WebhookDestinationDialog
			owner
			scope={JSON.stringify(scope)}
			hook={row?.hook ?? { id: "new", name: "" }}
			creating={!row}
			initial={initial}
			entries={entries}
			tasks={pinned ? [pinned, ...tasks] : tasks}
			paging={{
				search: pages.search,
				loading: !data,
				controls: data ? (
					pages.controls(data.cursor)
				) : (
					<ReadState error={error} />
				),
			}}
			onClose={onClose}
			onSave={async (selection, input) => {
				const source = row ?? input;
				if (!source) throw new Error(t("Invalid webhook setting."));
				const report = beginHookSave(scope, active);
				try {
					const made = await saveDestination(scope, selection, source);
					report(
						made
							? {
									made,
									path: hookPath(selection),
									destination: true,
									focus: focus.current,
								}
							: { text: t("Webhook settings saved."), tone: "info" },
					);
				} catch (error) {
					if (!active.current || !currentScope(scope)) {
						report({ text: messageOf(error), tone: "danger" });
						return;
					}
					reloadHooks();
					throw error;
				}
			}}
		/>
	);
}

function Revoke({
	scope,
	row,
	onClose,
}: {
	scope: HookScope;
	row: DeliveredHook;
	onClose(): void;
}) {
	const busy = useRef(false);
	const [saving, setSaving] = useState(false);
	const [failure, setFailure] = useState<string>();
	const destination = row.destination;
	return (
		<WebhookSheet
			title={t("Revoke the webhook")}
			onClose={() => {
				if (!busy.current) onClose();
			}}
			busy={busy}
		>
			<p>
				{t("Revoke {name}? Its URL stops working at once.", {
					name: row.hook.name,
				})}
			</p>
			<p className="hook-identity">
				{recipientLabel(
					destination.kind === "task" ? destination.task : destination.entry,
				)}
			</p>
			{failure && <Failure message={failure} />}
			<div className="actions" ref={saving ? holdOpen : undefined}>
				<button
					type="button"
					className="secondary"
					disabled={saving}
					onClick={onClose}
				>
					{t("Cancel")}
				</button>
				<button
					type="button"
					className="danger"
					disabled={saving}
					onClick={async () => {
						if (busy.current) return;
						busy.current = true;
						setSaving(true);
						try {
							await revokeDestination(scope, row);
							if (currentScope(scope)) {
								toast(t("Revoked."));
								onClose();
								reloadHooks();
							}
						} catch (error) {
							setFailure(messageOf(error));
						} finally {
							busy.current = false;
							setSaving(false);
						}
					}}
				>
					{t("Revoke")}
				</button>
			</div>
		</WebhookSheet>
	);
}
