/** The decision receipt survives every transition out of queued. Stopping means
 * the exact invocation was asked to stop, not that its effect was undone. */
export const transitions = {
	open: {
		approve: "queued",
		decline: "declined",
		withdraw: "withdrawn",
		invalidate: "stale",
		expire: "expired",
		stop: "cancelled",
	},
	queued: {
		dispatch: "dispatched",
		withdraw: "withdrawn",
		invalidate: "stale",
		expire: "expired",
		stop: "stopped",
	},
	dispatched: {
		stop: "stopping",
		succeeded: "succeeded",
		failed: "failed",
		stopped: "stopped",
		unknown: "unknown",
	},
	stopping: {
		succeeded: "succeeded",
		failed: "failed",
		stopped: "stopped",
		unknown: "unknown",
	},
	declined: {},
	withdrawn: {},
	stale: {},
	expired: {},
	cancelled: {},
	stopped: {},
	succeeded: {},
	failed: {},
	unknown: {},
} as const;

export type Phase = keyof typeof transitions;
export type ApprovalEvent = {
	[P in Phase]: keyof (typeof transitions)[P];
}[Phase];

export function nextPhase(
	from: Phase,
	event: ApprovalEvent,
): Phase | undefined {
	const edges: Partial<Record<ApprovalEvent, Phase>> = transitions[from];
	return Object.hasOwn(edges, event) ? edges[event] : undefined;
}
