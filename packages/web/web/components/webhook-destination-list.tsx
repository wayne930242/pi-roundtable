import { translate as t } from "../lib/messages.ts";
import { Icon } from "./icons.tsx";
import { Empty } from "./states.tsx";
import type { DeliveredHook } from "./webhook-panel.tsx";
import { WebhookRow } from "./webhook-parts.tsx";
import { installDestinationStyle } from "./webhook-recipient.tsx";

interface ListProps {
	owner: true;
	rows: readonly DeliveredHook[];
	onCreate(): void;
	onEdit(row: DeliveredHook): void;
	onRevoke(row: DeliveredHook): void;
}

/** Loaded owner results only. The host owns loading, failure, and the revoke confirmation. */
export function WebhookDestinationList(props: ListProps | { owner: false }) {
	if (!props.owner) return null;
	installDestinationStyle();
	return (
		<section className="hook-list stack">
			<div className="card-head">
				<h2>{t("Webhooks")}</h2>
				<button type="button" onClick={props.onCreate}>
					<Icon name="plus" size={16} />
					<span className="hook-long">{t("New webhook")}</span>
					<span className="hook-short">{t("Add")}</span>
				</button>
			</div>
			<p className="meta hook-long">
				{t("Each webhook sends notifications to one fixed entry or one task.")}
			</p>
			<h3>{t("Webhook destinations")}</h3>
			{props.rows.length ? (
				<ul className="stack">
					{props.rows.map((row) => (
						<WebhookRow
							key={row.hook.id}
							hook={row.hook}
							delivery={{
								destination: row.destination,
								onEdit: () => props.onEdit(row),
							}}
							onRevoke={() => props.onRevoke(row)}
						/>
					))}
				</ul>
			) : (
				<Empty>{t("No webhooks yet.")}</Empty>
			)}
		</section>
	);
}
