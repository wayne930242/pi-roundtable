import type { useBoard } from "./board-state.ts";
import { type PageState, unsent } from "./page-state.ts";
import { tabKey } from "./page-tab.ts";
import { navigate } from "./router.ts";
import { useCampaignRepeat } from "./standing-overview.ts";

/** The start of a standing task's next campaign by hand, from the head of its page or from the menu. */
export function useCampaignStart(
	{ data, writes, action }: ReturnType<typeof useBoard>,
	{ summary, campaign }: Pick<PageState, "summary" | "campaign">,
	/** Opens the handoff that was never sent, on the overview. */
	handoff: () => void,
): { ready: boolean; run(): void } {
	const first = unsent(summary);
	const repeats = useCampaignRepeat(
		summary,
		data.grant,
		data.cause,
		campaign && !!data.book?.standing,
	);
	return {
		ready: first || repeats,
		run() {
			const { id, assignmentVersion } = summary;
			if (first) {
				handoff();
				navigate("tasks", tabKey("about", id));
			} else if (summary.work) void writes.standing?.repeat(() => true);
			else action({ kind: "start", taskId: id, assignmentVersion });
		},
	};
}
