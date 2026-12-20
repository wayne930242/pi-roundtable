import type {
	ManagedAdmission,
	ManagedApprovals,
	ManagedCard,
	TaskLedger,
} from "pi-roundtable";
import type {
	ApprovalOrigin,
	ApprovalSnapshot,
	ManagedApprovalView,
	NativeApproval,
} from "../api-types.ts";
import type { OwnerDesk } from "./desk.ts";
import type { LiveAdmission } from "./live-approvals.ts";
import type { WebApprovals } from "./managed-source.ts";

const iso = (ms: number) => new Date(ms).toISOString();

/** No location by label, current assignee or most recent room. The ledger
 * contributes both the original location and its corresponding locked read. */
export class ApprovalProjection {
	constructor(
		readonly web: WebApprovals,
		readonly api: ManagedApprovals,
		readonly proof: ManagedAdmission,
		readonly ledger?: TaskLedger,
	) {}
	async prepare(card: ManagedCard) {
		if (card.source !== "task") return () => this.view(card);
		const location = await this.ledger?.approval?.(this.proof, {
			ref: card.ref,
			generation: card.generation,
		});
		if (!location) return;
		const {
			team,
			owner,
			taskId,
			conversationId,
			assignmentVersion,
			agent,
			turnId,
			standing,
		} = location;
		if (
			owner !== this.proof.principalId ||
			location.card.ref !== card.ref ||
			location.card.generation !== card.generation
		)
			return;
		return () =>
			this.view(location.card, {
				kind: "task",
				team,
				owner,
				taskId,
				conversationId,
				assignmentVersion,
				agent,
				turnId,
				...(standing && {
					standing: { slot: standing.slot, due: standing.due.toISOString() },
				}),
			});
	}
	view(
		card: ManagedCard,
		task?: ApprovalOrigin,
	): ManagedApprovalView | undefined {
		const { api, proof, web } = this;
		const turn = api.delivery?.(proof, card);
		if (!turn || web.runtime !== api) return;
		const room = web.room(proof, card);
		let origin: ApprovalOrigin;
		if (room) origin = { kind: "web", ...room, ...turn };
		else if (task && card.source === "task" && task.turnId === turn.turnId)
			origin = task;
		else if (card.source === "discord.owner.schedule" && turn.scheduled)
			origin = { kind: "personal", turnId: turn.turnId, scheduled: true };
		else return;
		const {
			ref,
			generation,
			heldAt,
			expiresAt,
			presenter,
			requester,
			message,
			phase,
			decision,
			stoppedAt,
			target,
			copy,
		} = card;
		const prompt = room && card.prompt;
		const frame = prompt && web.cards.view(prompt, card);
		if (phase === "open" && (expiresAt <= Date.now() || (prompt && !frame)))
			return;
		return {
			kind: "managed",
			ref,
			generation,
			origin,
			at: iso(heldAt),
			expiresAt: iso(expiresAt),
			presenter,
			requester,
			message,
			phase,
			...(copy && { copy }),
			...(prompt && { prompt }),
			...(frame && { frame }),
			...(decision && {
				decision: { choice: decision.choice, at: iso(decision.at) },
			}),
			...(stoppedAt !== undefined && { stoppedAt: iso(stoppedAt) }),
			...(target && { target }),
		};
	}
	async read(ref: string) {
		const card = await this.api.read(this.proof, ref);
		return card && this.prepare(card);
	}
	async list<T>(
		desk: OwnerDesk,
		login: LiveAdmission,
		send: (snapshot: ApprovalSnapshot) => T,
	) {
		const views = await Promise.all(
			(await this.api.list(this.proof)).map((card) => this.prepare(card)),
		);
		return desk.liveApprovals?.snapshot(login, (live, native) => {
			const cards: ApprovalSnapshot["cards"] = [...live];
			const eligible = new Set<string>();
			for (const view of views) {
				const card = view?.();
				if (card?.phase !== "open") continue;
				cards.push(card);
				if (card.prompt) eligible.add(card.prompt);
			}
			if (login.who.tier === "owner") native.push(...this.native(eligible));
			const unique = new Set(cards.map((c) => c.ref));
			if (!this.proof.current() || unique.size !== cards.length) return;
			cards.sort(
				(a, b) => a.at.localeCompare(b.at) || a.ref.localeCompare(b.ref),
			);
			return send({ cards, native });
		});
	}
	private native(eligible: Set<string>) {
		const entries: NativeApproval[] = [];
		for (const { frame } of this.web.cards.openFrames()) {
			if (frame.type !== "prompt") continue;
			const prompt = frame.prompt.id;
			entries.push({
				prompt,
				kind: "managed",
				canDecide: eligible.has(prompt),
			});
		}
		return entries;
	}
}
