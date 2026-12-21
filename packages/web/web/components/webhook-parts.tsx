// The parts the knight sheet's Webhooks section and the Webhooks page share: a webhook's row, the
// form that makes one, the dialog that shows its URL once, and the confirm that revokes it.

import {
	type SyntheticEvent,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type {
	CreatedWebhookView,
	WebhookView,
} from "../../src/webhooks/types.ts";
import { messageOf } from "../lib/api.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { toast } from "../lib/toast.ts";
import { beginHookSave, hookReturn } from "../lib/webhook-feedback.ts";
import {
	currentScope,
	type HookScope,
	hookAccessDenied,
} from "../lib/webhook-owner.ts";
import { roomHookPath, roomWebhooks } from "../lib/webhooks-api.ts";
import { Confirm } from "./confirm.tsx";
import { Select, TextField } from "./fields.tsx";
import { SecretUrlDialog } from "./secret-url-dialog.tsx";
import { Badge, Failure } from "./states.tsx";
import {
	type HookDestination,
	WebhookRecipient,
} from "./webhook-recipient.tsx";

/** One webhook: who made it, its use and its expiry, never its URL. */
export function WebhookDetails({ hook }: { hook: WebhookView }) {
	const { timeZone } = useConfig();
	return (
		<>
			<div className="card-head">
				<strong>{hook.name}</strong>
				{hook.once ? <Badge>{t("One post")}</Badge> : null}
			</div>
			{hook.taskRecipient && <FilingRecipient recipient={hook.taskRecipient} />}
			<p className="meta">
				<span className="hook-origin">
					{hook.createdBy === "owner"
						? t("Made by an owner")
						: t("Made by the knight")}
					{" · "}
					{t("Created {at}", { at: when(hook.created, timeZone) })}
					{" · "}
				</span>
				{hook.lastUsed
					? t("Last used {at}", { at: when(hook.lastUsed, timeZone) })
					: t("Never used")}
				{" · "}
				{hook.expiresAt
					? t("Expires {at}", { at: when(hook.expiresAt, timeZone) })
					: t("Never expires")}
			</p>
		</>
	);
}

export function FilingRecipient({
	recipient,
}: {
	recipient: NonNullable<WebhookView["taskRecipient"]>;
}) {
	return (
		<p className="meta hook-filing">
			{recipient.isMe
				? t("Task recipient: {name} (you)", { name: recipient.displayName })
				: t("Task recipient: {name} (another owner)", {
						name: recipient.displayName,
					})}
		</p>
	);
}

/** Legacy lists have no destination data and must not offer an edit action. */
export function WebhookRow(props: {
	hook: WebhookView;
	delivery?: {
		destination: HookDestination;
		onEdit(): void;
	};
	onRevoke(): void;
}) {
	const { hook, delivery } = props;
	return (
		<li
			className={delivery ? "grant hook-bound" : "grant"}
			data-webhook={hook.id}
		>
			<WebhookDetails hook={hook} />
			{delivery && <WebhookRecipient {...delivery} />}
			<div className="actions">
				{delivery && (
					<button type="button" className="secondary" onClick={delivery.onEdit}>
						{t("Set destination")}
					</button>
				)}
				<button type="button" className="danger" onClick={props.onRevoke}>
					{t("Revoke")}
				</button>
			</div>
		</li>
	);
}

/** Only input and the submission lock may outlive a connection. Never keep the reply here. */
export function useRoomDraft() {
	const [name, setName] = useState("");
	const [expiry, setExpiry] = useState("");
	const [busy, setBusy] = useState(false);
	const pending = useRef(false);
	const nameId = useId();
	return { nameId, name, setName, expiry, setExpiry, busy, setBusy, pending };
}

/** Makes a webhook of the knight's room: a name and an optional expiry. */
export function WebhookForm(props: {
	agent: string;
	scope?: HookScope;
	draft?: ReturnType<typeof useRoomDraft>;
	onMade(made: CreatedWebhookView): void;
}) {
	const local = useRoomDraft();
	const { nameId, name, setName, expiry, setExpiry, busy, setBusy, pending } =
		props.draft ?? local;
	const [failure, setFailure] = useState<string>();
	const expiryId = useId();
	const active = useRef(false);
	useLayoutEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
		};
	}, []);
	const create = async (event: SyntheticEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (pending.current || !name.trim()) return;
		pending.current = true;
		setBusy(true);
		setFailure(undefined);
		const { scope, agent } = props;
		let report: ReturnType<typeof beginHookSave> | undefined;
		try {
			if (scope) report = beginHookSave(scope, active);
			const focus =
				scope &&
				hookReturn(
					event.currentTarget
						.closest("details")
						?.querySelector(".card-head button") ?? null,
					props.draft ? { field: nameId } : "page",
				);
			const made = await roomWebhooks(scope).create(agent, {
				name: name.trim(),
				...(expiry ? { expiresInMinutes: Number(expiry) } : {}),
			});
			report?.({ made, path: roomHookPath(agent), destination: false, focus });
			setName("");
			if (props.draft) setExpiry("");
			if (scope && (!active.current || !currentScope(scope))) return;
			props.onMade(made);
		} catch (refused) {
			if (props.draft && hookAccessDenied(refused)) {
				setName("");
				setExpiry("");
			}
			if (scope && (!active.current || !currentScope(scope)))
				report?.({ text: messageOf(refused), tone: "danger" });
			else setFailure(messageOf(refused));
		} finally {
			pending.current = false;
			setBusy(false);
		}
	};
	return (
		<form className="stack" onSubmit={create}>
			<label htmlFor={nameId}>
				{t("Webhook name")}
				<TextField
					id={nameId}
					value={name}
					readOnly={props.scope && busy}
					maxLength={80}
					required
					autoComplete="off"
					onChange={(event) => setName(event.target.value)}
				/>
			</label>
			<WebhookExpiry
				id={expiryId}
				value={expiry}
				change={setExpiry}
				disabled={props.scope && busy}
			/>
			{failure ? <Failure message={failure} /> : null}
			<div className="actions">
				<button type="submit" disabled={busy || !name.trim()}>
					{t("Make a webhook")}
				</button>
			</div>
		</form>
	);
}

export function WebhookExpiry({
	id,
	value,
	change,
	disabled,
}: {
	id: string;
	value: string;
	change(value: string): void;
	disabled?: boolean;
}) {
	return (
		<label htmlFor={id}>
			{t("Expires")}
			<Select
				id={id}
				disabled={disabled}
				value={value}
				onChange={(event) => change(event.target.value)}
			>
				<option value="">{t("Never")}</option>
				<option value="60">{t("1 hour")}</option>
				<option value="1440">{t("1 day")}</option>
				<option value="10080">{t("7 days")}</option>
			</Select>
		</label>
	);
}

/** A new webhook's URL, shown this once. */
export function WebhookUrlDialog(props: {
	shown: { name: string; url: string; destination?: boolean } | undefined;
	onClose(): void;
}) {
	const { shown } = props;
	return (
		<SecretUrlDialog
			immediate={shown?.destination !== undefined}
			{...(shown
				? {
						shown: {
							title: t("Webhook URL of {name}", { name: shown.name }),
							note: shown.destination
								? t(
										"This URL is shown only once. Anyone with it can send notifications. Keep it secret. Update the sending service before revoking any old URL.",
									)
								: t(
										"This URL is shown only this once, and anyone who has it can post into this room. Keep it in a secret store, such as a GitHub secret, never in a repository or a message.",
									),
							label: t("Webhook URL"),
							url: shown.url,
						},
					}
				: {})}
			onClose={props.onClose}
		/>
	);
}

/** Asks before revoking a knight's webhook; `hook` open asks. */
export function RevokeWebhook(props: {
	agent: string;
	scope?: HookScope;
	hook: WebhookView | undefined;
	onClose(): void;
	onRevoked(): void;
}) {
	const { hook } = props;
	return (
		<Confirm
			open={hook !== undefined}
			title={t("Revoke the webhook")}
			confirmLabel={t("Revoke")}
			tone="danger"
			onClose={props.onClose}
			onConfirm={async () => {
				if (!hook) return;
				await roomWebhooks(props.scope).revoke(props.agent, hook.id);
				if (props.scope && !currentScope(props.scope)) return;
				toast(t("Revoked."));
				props.onRevoked();
			}}
		>
			<p>
				{t("Revoke {name}? Its URL stops working at once.", {
					name: hook?.name ?? "",
				})}
			</p>
		</Confirm>
	);
}
