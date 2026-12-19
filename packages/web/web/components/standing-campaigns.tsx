import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CampaignRow } from "../../src/api-types.ts";
import { translate as t } from "../lib/messages.ts";
import type { StandingContext } from "../lib/standing-proposal.ts";
import { campaigns } from "../lib/standing-transport.ts";
import { useRead } from "../lib/task-board-reads.ts";
import { targetOf } from "../lib/task-view.ts";

/** One complete, authorized history per surface, not one read per proposal. */
export function useProposalCampaigns(
	{ grant, task, cause }: StandingContext,
	enabled = true,
) {
	const { id, assignee, assignmentVersion, version, sessions } = task;
	// Campaigns validate exact links. A new preview or branch origin doesn't
	// change a link and must not restart a walk already on its second page.
	const links = useMemo(
		() => JSON.stringify(sessions.map((s) => [targetOf(s), s.agent])),
		[sessions],
	);
	const scope = useMemo(
		() => ({ grant, id, assignee, assignmentVersion, version, links, enabled }),
		[grant, id, assignee, assignmentVersion, version, links, enabled],
	);
	const latestTask = useRef(task);
	useLayoutEffect(() => {
		latestTask.current = task;
	}, [task]);
	const [held, receive] = useState<{
		scope: typeof scope;
		all: CampaignRow[];
	}>();
	const load = useMemo(() => {
		if (scope.enabled)
			return async (signal: AbortSignal) => ({
				scope,
				all: await campaigns(scope.grant, latestTask.current, signal),
			});
	}, [scope]);
	const failed = useRead(grant, cause, load, receive);
	const all = !failed && held?.scope === scope ? held.all : undefined;
	return { all, open: all?.filter((row) => !row.closed), failed };
}

function names(rows: CampaignRow[]) {
	return rows
		.map((row) => row.number)
		.sort((a, b) => a - b)
		.map((number) => t("Campaign {number}", { number }))
		.join(t(", "));
}

export function OtherOpenCampaigns({
	open,
	origin,
}: {
	open?: CampaignRow[];
	origin: string | null;
}) {
	if (!open?.some((row) => row.conversationId === origin)) return null;
	const others = open.filter((row) => row.conversationId !== origin);
	if (!others.length) return null;
	const campaigns = names(others);
	return (
		<p>
			{others.length === 1
				? t("{campaigns} is also open. Choose the source when you confirm.", {
						campaigns,
					})
				: t("{campaigns} are also open. Choose the source when you confirm.", {
						campaigns,
					})}
		</p>
	);
}

export function OriginalInstructions({ all }: { all: CampaignRow[] }) {
	return (
		<small>
			{t("The original instructions stay with {campaigns}.", {
				campaigns: names(all),
			})}
		</small>
	);
}

export function RetainedLists({
	open,
	selected,
}: {
	open: CampaignRow[];
	selected: CampaignRow;
}) {
	const others = open.filter((row) => row !== selected);
	if (!others.length) return null;
	const campaigns = names(others);
	return (
		<p>
			{others.length === 1
				? t("{campaigns} keeps its own list.", { campaigns })
				: t("{campaigns} keep their own lists.", { campaigns })}
		</p>
	);
}
