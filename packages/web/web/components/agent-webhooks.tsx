import { useId, useState } from "react";
import type { WebhookView } from "../../src/webhooks/types.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { taskWorkspace } from "../lib/primary-chat.ts";
import { useReloadable } from "../lib/use-reloadable.ts";
import { type HookScope, useHookScope } from "../lib/webhook-owner.ts";
import { roomWebhooks } from "../lib/webhooks-api.ts";
import { Empty, Failure, Loading } from "./states.tsx";
import {
	RevokeWebhook,
	WebhookForm,
	WebhookRow,
	WebhookUrlDialog,
} from "./webhook-parts.tsx";

/** The More tab's webhooks of a permanent knight: what posts into its room from outside, and how to make one. */
export function AgentWebhooks(props: { agent: string }) {
	const workspace = taskWorkspace(useConfig());
	const scope = useHookScope();
	if (workspace && !scope) return null;
	return (
		<Room
			key={JSON.stringify([props.agent, workspace && scope])}
			agent={props.agent}
			scope={workspace ? scope : undefined}
		/>
	);
}

function Room({ agent, scope }: { agent: string; scope?: HookScope }) {
	const { data, error, reload } = useReloadable(() =>
		roomWebhooks(scope).list(agent),
	);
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
			<WebhookForm
				agent={agent}
				scope={scope}
				onMade={(made) => {
					if (!scope) setShown({ name: made.webhook.name, url: made.url });
					reload();
				}}
			/>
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
