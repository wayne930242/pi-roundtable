import type {
	BackgroundRunsAs,
	BackgroundTurn,
	ChannelClaim,
} from "../contract/channels.ts";
import { IdentityError } from "../domain/errors.ts";
import {
	type IdentityService,
	systemSpeaker,
} from "../identity/identity-service.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type { Speaker } from "../identity/speakers.ts";
import { checkedTurn } from "./delegated-report.ts";
import { isSystemTurn } from "./system-turns.ts";

type Binding = NonNullable<BackgroundTurn["approval"]>;
interface ScheduledFence {
	speaker: Speaker;
	check(): Promise<boolean>;
	claim?: ChannelClaim;
	current?: () => boolean;
}
const scheduled = new WeakMap<Binding, ScheduledFence>();

/** Private to the scheduler: an ordinary caller-supplied speaker is never evidence. */
export function pinSchedule(
	binding: Binding,
	speaker: Speaker,
	check: ScheduledFence["check"],
) {
	const fence: ScheduledFence = { speaker: { ...speaker }, check };
	scheduled.set(binding, fence);
	return {
		name: () => fence.claim?.name,
		current: () => fence.current?.() === true,
	};
}

/** Recovery can await a remote surface. Re-check the exact schedule before handing it over. */
export async function deliverScheduled(
	turn: BackgroundTurn,
	speaker: Speaker,
	principals: Pick<IdentityService, "speakerFor"> | undefined,
	owner: () => ChannelClaim | undefined,
	claim: ChannelClaim,
) {
	const { approval } = turn;
	if (approval && owner() === claim && scheduled.has(approval)) {
		const fresh = await checkBackground(turn, principals, owner, claim);
		if ("skipped" in fresh)
			return { status: "skipped", reason: fresh.skipped } as const;
		speaker = fresh.speaker;
	}
	if (!approval || owner() !== claim || !claim.backgroundWithApproval)
		return { status: "skipped", reason: "approval handler changed" } as const;
	return claim.backgroundWithApproval({
		...checkedTurn(turn, speaker),
		approval,
	});
}

/** Schedule precheck and queued dispatch must check the same capability, before any claim hook. */
export async function checkBackground(
	turn: BackgroundTurn,
	principals: Pick<IdentityService, "speakerFor"> | undefined,
	owner: () => ChannelClaim | undefined,
	queuedClaim?: ChannelClaim,
): Promise<BackgroundRunsAs> {
	const { approval } = turn;
	const fence = approval && scheduled.get(approval);
	if (fence && !(await fence.check().catch(() => false)))
		return { skipped: "the schedule destination changed" };
	const runs = await speakerOf(turn, principals);
	if ("skipped" in runs) return runs;
	const claim = owner();
	if (fence) {
		const { speaker } = fence;
		if (
			(fence.claim && fence.claim !== claim) ||
			runs.speaker.principalId !== speaker.principalId ||
			runs.speaker.id !== speaker.id ||
			runs.speaker.tier !== speaker.tier
		)
			return { skipped: "the schedule creator or claim changed" };
		fence.claim = claim;
		fence.current = () =>
			!!claim &&
			owner() === claim &&
			typeof claim.background === "function" &&
			typeof claim.backgroundWithApproval === "function";
	}
	if (
		approval !== undefined &&
		(typeof claim?.background !== "function" ||
			typeof claim.backgroundWithApproval !== "function" ||
			(queuedClaim && queuedClaim !== claim))
	)
		return {
			skipped: "no matching conversation handles scheduled approvals here",
		};
	const refusal = await claim?.backgroundRefusal?.({
		...checkedTurn(turn, runs.speaker),
		...(approval !== undefined && { approval }),
	});
	return refusal === undefined ? runs : { skipped: refusal };
}

/**
 * Who a background turn runs as, before its claim has the last word: the system principal for
 * the host's own turn, at its tier; otherwise its author's principal, which the identity service
 * checks and caps at the lower of the turn's tier and theirs. Why not, when it may not run;
 * throws when the identity service cannot tell.
 */
export async function speakerOf(
	turn: BackgroundTurn,
	principals: Pick<IdentityService, "speakerFor"> | undefined,
): Promise<BackgroundRunsAs> {
	const { author, tier } = turn;
	if (!author?.principalId || !tier)
		return {
			skipped:
				"a background turn names its author's principal (author.principalId) and the tier it runs at (tier); this one does not",
		};
	if (author.principalId === SYSTEM_PRINCIPAL)
		return isSystemTurn(turn)
			? { speaker: { ...systemSpeaker(tier), name: author.name } }
			: {
					skipped: `only the host itself starts a turn as the system principal "${SYSTEM_PRINCIPAL}"`,
				};
	if (!principals)
		return {
			skipped: "the host has no identity service to check whom it runs as",
		};
	try {
		const checked = await principals.speakerFor(author.principalId, tier);
		return {
			speaker: {
				id: author.id,
				name: author.name,
				tier: checked.tier,
				principalId: checked.principalId,
			},
		};
	} catch (error) {
		if (!(error instanceof IdentityError)) throw error;
		return { skipped: error.message };
	}
}
