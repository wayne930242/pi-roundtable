import { campaignRevision, campaignTools } from "../domain/campaign-tools.ts";
import { planOrder, type SessionPlan } from "../domain/sessions.ts";
import type {
	ManagedCall,
	ManagedSource,
} from "../plugin-api/managed-approvals.ts";
import { InvalidOperation } from "./approval-record.ts";
import type { ChannelSession } from "./runtime-types.ts";

/** Bind to this source's actual extensions at registration. Across a restart
 * require the same ordered ledger declarations, not merely idle revision numbers. */
export function campaignPlan(source: ManagedSource, plan: () => SessionPlan) {
	const ledger = campaignTools.sources.get(source);
	if (!ledger) return;
	const slots = planOrder(plan()).flatMap((owner, index) => {
		const tool = campaignTools.tools.get(owner);
		return tool?.ledger === ledger
			? [{ owner, index, tool, extension: owner.name }]
			: [];
	});
	if (!slots.length) return;
	const stamp = JSON.stringify(
		slots.map(({ index, extension, tool }) => [
			index,
			extension,
			tool.name,
			campaignRevision.active,
			campaignRevision.idle,
		]),
	);
	function intact() {
		const entries = planOrder(plan());
		return slots.every(
			({ owner, index, tool, extension }) =>
				entries[index] === owner &&
				owner.snapshot === tool.snapshot &&
				owner.name === extension &&
				campaignTools.tools.get(owner) === tool,
		);
	}
	return {
		/** Compute only the state expected after the guard exits. Never install
		 * a tool or keep a handle to the turn, its lease or its cancellation. */
		capture(cs: ChannelSession, call: ManagedCall) {
			// An older non-campaign link can still run on a campaign-enabled host.
			if (
				slots.every(
					({ owner }) => owner.snapshot().revision === campaignRevision.idle,
				)
			)
				return;
			if (!intact()) throw new InvalidOperation();
			const revisions = planOrder(plan()).map(
				(owner) => owner.snapshot().revision,
			);
			if (JSON.stringify(revisions) !== cs.revisions)
				throw new InvalidOperation();
			const selected = [...cs.tools];
			for (const { owner, index, tool, extension } of slots) {
				const registration = { owner, path: `<inline:${extension}>` };
				if (
					tool.name === call.tool ||
					!tool.active(call) ||
					revisions[index] !== campaignRevision.active ||
					!cs.managed?.installations.path(cs.session, tool.name, registration)
				)
					throw new InvalidOperation();
				revisions[index] = campaignRevision.idle;
				const at = selected.indexOf(tool.name);
				if (at !== -1) selected.splice(at, 1);
			}
			return { stamp, revisions: JSON.stringify(revisions), selected };
		},
		settled(cs: ChannelSession, expected: string) {
			return (
				expected === stamp &&
				intact() &&
				slots.every(
					({ owner, tool }) =>
						owner.snapshot().revision === campaignRevision.idle &&
						!cs.session.getToolDefinition(tool.name),
				)
			);
		},
	};
}
