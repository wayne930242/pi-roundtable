import {
	type ManagedAdmission,
	type ManagedApprovals,
	type ManagedRef,
	type ManagedSource,
	PluginError,
	type Speaker,
	type SurfaceApprovalInput,
	type TurnApproval,
} from "pi-roundtable";
import type { RefusalCode } from "../api-types.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { ManagedDesk, type NativeCard } from "./desk-managed.ts";
import type { OwnerDeskOptions } from "./desk-types.ts";
import type { LiveAdmission } from "./live-approval-access.ts";
import { registerWebAdmissions } from "./managed-admission.ts";
import { WebSeats } from "./managed-seat.ts";

interface Visitor {
	actor: Speaker;
	identity: { provider: string; subject: string };
	native?: NativeCard;
	rooms: Map<string, { generation: string; room: string; seat: string }>;
}

/** Exactly one adapter for this Web surface. The projected card and its native
 * socket both enter here, and the runtime owns the only decision and queue. */
export class WebApprovals {
	readonly #host: OwnerAppOptions;
	readonly #tools: readonly string[];
	readonly #seats: WebSeats;
	readonly #visitors = new WeakMap<ManagedAdmission, Visitor>();
	#admit?: ReturnType<typeof registerWebAdmissions>;
	#producer?: TurnApproval["producer"];
	#api?: ManagedApprovals;
	#cards?: ManagedDesk;
	constructor(host: OwnerAppOptions, tools: readonly string[]) {
		this.#host = host;
		this.#tools = tools;
		this.#seats = new WebSeats(host);
	}
	attach(desk: OwnerDeskOptions) {
		this.#cards = new ManagedDesk(desk, (call) => this.#seats.visible(call));
	}
	get ledger() {
		return this.#host.approvalLedger?.();
	}
	get runtime() {
		if (
			this.#producer &&
			this.#api === this.#host.agents.runtime.managedApprovals
		)
			return this.#api;
		return undefined;
	}
	room(proof: ManagedAdmission, key: ManagedRef) {
		const origin = this.#visitors.get(proof)?.rooms.get(key.ref);
		if (origin?.generation === key.generation)
			return { room: origin.room, seat: origin.seat };
	}
	get cards() {
		if (!this.#cards) throw new PluginError("Missing Web approval desk");
		return this.#cards;
	}
	register() {
		const { agents, identity, registry, surface, sourceVeto } = this.#host;
		const api = agents.runtime.managedApprovals;
		if (
			!api ||
			this.#api ||
			!agents.approvalSeat ||
			!agents.lockWorkSource ||
			!sourceVeto ||
			!agents.team.teamId ||
			!identity.watchRevocations ||
			registry.surface !== surface
		)
			throw new PluginError(
				"Web managed approvals require the built-in runtime, identity and team",
			);
		this.#admit = registerWebAdmissions(api, this.#host);
		this.#producer = api.register({
			name: `web.${surface}.room`,
			version: 1,
			tools: this.#tools,
			resolve: (call) => this.#seats.resolve(call),
			waiting: async (tx, call) =>
				(await this.#seats.lock(tx, call))?.() === true,
			grace: this.cards.grace,
			check: this.#check,
		});
		this.#api = api;
	}
	readonly approvals = (input: SurfaceApprovalInput) =>
		this.#producer && this.#seats.issue(input, this.#producer);
	dispose() {
		this.#producer = undefined;
		this.#admit = undefined;
		this.#seats.dispose();
		this.#cards?.dispose();
	}

	withAdmission<T>(
		login: LiveAdmission,
		use: (proof: ManagedAdmission) => Promise<T>,
	) {
		return this.#visit(login, use);
	}
	async #visit<T>(
		login: LiveAdmission,
		use: (proof: ManagedAdmission) => Promise<T>,
		native?: NativeCard,
	) {
		const { who } = login;
		if (!who.actor) return;
		const { provider, subject } = who.actor;
		const actor: Speaker = {
			id: who.speakerId,
			name: who.name,
			tier: who.tier,
			principalId: who.principalId,
		};
		return this.#admit?.(login, async (proof) => {
			this.#visitors.set(proof, {
				actor,
				identity: { provider, subject },
				rooms: new Map(),
				native,
			});
			return use(proof);
		});
	}
	readonly #check: ManagedSource["check"] = async (tx, call, event) => {
		const historical =
			event.receipt === true ||
			(!!event.decisionRequestId &&
				(event.kind === "control" || event.kind === "stop"));
		const evidence = historical ? this.#seats.evidence(call) : undefined;
		const seat = historical
			? evidence?.current
			: await this.#seats.lock(tx, call, event);
		if (!seat || !this.#producer) return;
		if (event.kind === "publish" || event.kind === "auto")
			return { current: seat };
		const { admission, key, prompt } = event;
		if (!admission || !key || !admission.current()) return;
		const visitor = this.#visitors.get(admission);
		if (visitor?.actor.tier !== "owner") return;
		const { actor, identity, native } = visitor;
		if (
			native &&
			(native.room !== call.channel ||
				native.prompt !== prompt ||
				native.key.ref !== key.ref ||
				native.key.generation !== key.generation)
		)
			return;
		const { agents } = this.#host;
		if (
			!(await agents.lockWorkSource?.(tx, {
				ownerId: actor.principalId,
				identity,
				definition: evidence?.definition ?? null,
			}))
		)
			return;
		// Historical proof skips the live seat. Only a receipt read needs the
		// room's exclusion veto through delivery, not an approved call's Stop.
		const receiptVeto = event.receipt
			? await this.#host.sourceVeto?.(call.channel, tx)
			: undefined;
		const current = () =>
			seat() &&
			(!event.receipt || receiptVeto?.() === false) &&
			admission.current() &&
			this.#api === agents.runtime.managedApprovals;
		if (!current()) return;
		if (event.kind === "read" && call.agent)
			visitor.rooms.set(key.ref, {
				generation: key.generation,
				room: call.channel,
				seat: call.agent.name,
			});
		// Active agent/group rooms are writable by owners. The runtime intersects
		// this decision permission with the original tier, named and personal rules;
		// Stop is an independent room capability, not a consequence of that decision.
		return {
			current,
			actor: { ...actor },
			read: true,
			decide: true,
			stop: true,
			...(native && { approvedPrompt: prompt }),
		};
	};
	capture(
		prompt: string,
		action: "approve" | "decline" | "stop",
		room?: string,
	) {
		const api = this.#api;
		const entry = this.cards.get(prompt, action === "stop");
		if (!entry || !api) return;
		return async (login: LiveAdmission): Promise<RefusalCode | undefined> => {
			if (room !== undefined && entry.room !== room) return "unknown_prompt";
			const result = await this.#visit(
				login,
				async (proof) => {
					if (this.cards.get(prompt, action === "stop") !== entry) return;
					const request = { ...entry.key, requestId: crypto.randomUUID() };
					if (action !== "stop")
						return api.decide(proof, { ...request, choice: action });
					const control = await api.control(proof, entry.key);
					if (
						!control ||
						!proof.current() ||
						this.cards.get(prompt, true) !== entry
					)
						return;
					return api.stop(proof, { ...request, target: control.target });
				},
				entry,
			);
			if (!result) return "unknown_prompt";
		};
	}
}
