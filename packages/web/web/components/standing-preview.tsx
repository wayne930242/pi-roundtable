import { useMemo, useState } from "react";
import type { TaskTodoView } from "../../src/api-types.ts";
import { translate as t } from "../lib/messages.ts";
import type { StandingContext } from "../lib/standing-proposal.ts";
import { unfinished } from "../lib/standing-transport.ts";
import { useRead } from "../lib/task-board-reads.ts";
import { useKnight } from "./campaign-history.tsx";
import { TaskPortrait } from "./task-index.tsx";

export function useUnfinished(
	{ grant, cause, task: { id } }: StandingContext,
	cid?: string,
) {
	const scope = useMemo(() => ({ grant, id, cid }), [grant, id, cid]);
	const load = useMemo(() => {
		const { cid } = scope;
		if (cid)
			return async (signal: AbortSignal) => ({
				scope,
				rows: await unfinished(scope.grant, scope.id, cid, signal),
			});
	}, [scope]);
	const [held, set] = useState<{ scope: typeof scope; rows: TaskTodoView[] }>();
	const failed = useRead(grant, cause, load, set);
	return {
		failed,
		items: !failed && held?.scope === scope ? held.rows : undefined,
	};
}
function Item({ item }: { item: TaskTodoView }) {
	const knight = useKnight(item.assignee);
	const p = item.progress;
	return (
		<li>
			<strong>{item.title}</strong>
			<span data-progress={p.status}>
				{p.status === "pending"
					? t("To do")
					: p.status === "working"
						? t("In progress")
						: p.status === "blocked"
							? t("Blocked")
							: t("Waiting for a reply")}
				{p.status === "waiting"
					? ` · ${p.who} · ${p.what}`
					: p.status !== "pending" && p.text
						? ` · ${p.text}`
						: ""}
			</span>
			<span>
				<TaskPortrait agent={knight} size={20} />
				{knight.name}
			</span>
		</li>
	);
}
export function StandingPreview({ items }: { items: TaskTodoView[] }) {
	return items.length ? (
		<ul className="standing-preview">
			{items.map((item) => (
				<Item key={item.id} item={item} />
			))}
		</ul>
	) : (
		<p>{t("No unfinished items.")}</p>
	);
}
