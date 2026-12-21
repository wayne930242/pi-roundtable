import { useId, useLayoutEffect, useState } from "react";
import type { WebhookView } from "../../src/webhooks/types.ts";
import { useAgentSheet } from "../lib/agent-sheet.ts";
import { messageOf } from "../lib/api.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { taskWorkspace } from "../lib/primary-chat.ts";
import { useReloadable } from "../lib/use-reloadable.ts";
import { useHookVisit } from "../lib/webhook-feedback.ts";
import {
	type HookScope,
	hookAccessDenied,
	reloadHooks,
	useHookRead,
	useHookScope,
} from "../lib/webhook-owner.ts";
import { roomWebhooks } from "../lib/webhooks-api.ts";
import { Empty, Failure, Loading } from "./states.tsx";
import {
	RevokeWebhook,
	useRoomDraft,
	WebhookForm,
	WebhookRow,
	WebhookUrlDialog,
} from "./webhook-parts.tsx";

/** The More tab's webhooks of a permanent knight: what posts into its room from outside, and how to make one. */
export function AgentWebhooks({ agent }: { agent: string }) {
	return taskWorkspace(useConfig()) ? (
		<WorkspaceVisit agent={agent} />
	) : (
		<LegacyRoom key={agent} agent={agent} />
	);
}

function WorkspaceVisit({ agent }: { agent: string }) {
	const scope = useHookScope();
	const visit = useHookVisit(scope);
	const sheet = useAgentSheet();
	if (visit === undefined) return null;
	return (
		<WorkspaceRoom
			key={JSON.stringify([agent, sheet?.id, visit])}
			agent={agent}
			scope={scope}
		/>
	);
}

function WorkspaceRoom({ agent, scope }: { agent: string; scope?: HookScope }) {
	const draft = useRoomDraft();
	return scope ? (
		<PinnedRoom
			key={scope.connects}
			agent={agent}
			scope={scope}
			draft={draft}
		/>
	) : null;
}

function LegacyRoom({ agent }: { agent: string }) {
	const list = useReloadable(() => roomWebhooks().list(agent));
	return <Room agent={agent} {...list} />;
}

interface Pinned {
	agent: string;
	scope: HookScope;
	draft: ReturnType<typeof useRoomDraft>;
}

function PinnedRoom(props: Pinned) {
	const { agent, scope, draft } = props;
	// A ready socket alone doesn't prove the browser cookie still has access to this knight.
	const { data, error } = useHookRead(scope, agent, async () => {
		try {
			return { hooks: await roomWebhooks(scope).list(agent) };
		} catch (error) {
			if (hookAccessDenied(error)) return { denied: messageOf(error) };
			throw error;
		}
	});
	const { setName, setExpiry } = draft;
	useLayoutEffect(() => {
		if (data?.denied !== undefined) {
			setName("");
			setExpiry("");
		}
	}, [data, setName, setExpiry]);
	return (
		<Room
			{...props}
			data={data?.hooks}
			error={error ?? data?.denied}
			reload={reloadHooks}
		/>
	);
}

function Room({
	agent,
	scope,
	draft,
	data,
	error,
	reload,
}: (Pinned | { agent: string; scope?: never; draft?: never }) & {
	data?: WebhookView[];
	error?: string;
	reload(): void;
}) {
	const [shown, setShown] = useState<{ name: string; url: string }>();
	const [revoking, setRevoking] = useState<WebhookView>();
	const titleId = useId();
	return (
		<section className="card stack" aria-labelledby={titleId}>
			<h3 id={titleId}>{t("Webhooks")}</h3>
			<p className="meta">
				{t(
					"A JSON POST to a webhook's URL shows in this room and starts a report turn, as a Discord webhook does. What it posts is untrusted input.",
				)}
			</p>
			{error ? <Failure message={error} /> : null}
			{data === undefined && !error ? <Loading /> : null}
			{data?.length === 0 ? <Empty>{t("No webhooks yet.")}</Empty> : null}
			{data?.length ? (
				<ul className="grants">
					{data.map((hook) => (
						<WebhookRow
							key={hook.id}
							hook={hook}
							onRevoke={() => setRevoking(hook)}
						/>
					))}
				</ul>
			) : null}
			{(!scope || data) && (
				<WebhookForm
					agent={agent}
					scope={scope}
					draft={draft}
					onMade={(made) => {
						if (scope) return;
						setShown({ name: made.webhook.name, url: made.url });
						reload();
					}}
				/>
			)}
			<WebhookUrlDialog shown={shown} onClose={() => setShown(undefined)} />
			<RevokeWebhook
				agent={agent}
				scope={scope}
				hook={revoking}
				onClose={() => setRevoking(undefined)}
				onRevoked={reload}
			/>
		</section>
	);
}
