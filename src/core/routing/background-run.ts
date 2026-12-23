import type {
	BackgroundTurn,
	ChannelClaim,
	ScheduledOutcome,
} from "../contract/channels.ts";
import { HostStoppingError } from "../kernel/errors.ts";
import { checkBackground, deliverScheduled } from "./background-speaker.ts";
import { recoverFresh } from "./channel-restart.ts";
import type { ChannelRouterOptions } from "./channel-router.ts";
import { checkedTurn, DelegatedReport } from "./delegated-report.ts";
import { withdrawn } from "./withdrawal.ts";

type Options = Pick<
	ChannelRouterOptions,
	"queue" | "targets" | "principals" | "surfaces" | "logger"
>;

/** The outcome of a background turn the host did not start because it is shutting down. */
const stopping = (): ScheduledOutcome => ({
	status: "skipped",
	reason: new HostStoppingError().message,
});

/**
 * Runs a turn nobody wrote through the claim that owns its channel, inside the channel's queue
 * unless that claim queues its own; never rejects.
 */
export async function runBackground(
	turn: BackgroundTurn,
	options: Options,
	owner: () => ChannelClaim | undefined,
): Promise<ScheduledOutcome> {
	const report = DelegatedReport.take(turn);
	const { queue, principals } = options;
	if (queue.closed) return stopping();
	if (!options.targets(turn.target))
		return {
			status: "skipped",
			reason: `no plugin contributes the background target "${turn.target}"`,
		};
	const run = async (): Promise<ScheduledOutcome> => {
		const claim = owner();
		if (!claim?.background)
			return {
				status: "skipped",
				reason: "no conversation takes background turns here",
			};
		const runs = await checkBackground(turn, principals, owner, claim);
		if ("skipped" in runs)
			return {
				status: "skipped",
				reason: (await withdrawn(turn)) ?? runs.skipped,
			};
		await recoverFresh(options, turn.channel, claim);
		const gone = await withdrawn(turn);
		if (gone !== undefined) return { status: "skipped", reason: gone };
		const { speaker } = runs;
		if (turn.approval !== undefined)
			return deliverScheduled(turn, speaker, principals, owner, claim);
		const admitted = checkedTurn(turn, speaker);
		if (!report) return claim.background(admitted);
		const deliver = claim.background.bind(claim);
		return report(admitted, deliver, () => owner() === claim);
	};
	try {
		return await (owner()?.queuesBackground
			? run()
			: queue.run(turn.channel, run));
	} catch (error) {
		if (error instanceof HostStoppingError) return stopping();
		return { status: "failed", error: String(error) };
	}
}
