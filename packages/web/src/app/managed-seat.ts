import { isDeepStrictEqual } from "node:util";
import type { TransactionSQL } from "bun";
import {
	isHelper,
	type ManagedCall,
	type ManagedCheck,
	PluginError,
	roomOf,
	type SurfaceApprovalInput,
	SYSTEM_PRINCIPAL,
	type TurnApproval,
} from "pi-roundtable";
import type { OwnerAppOptions } from "./app-options.ts";

interface Origin {
	input: SurfaceApprovalInput;
	proof: string;
	published: Map<string, { generation: string; current(): boolean }>;
	current(agent: string): boolean;
	retire(): void;
}

/** One server-issued locator per original turn or round. Never recover live
 * room or seat identity from a label, a wire field or a previous process. */
export class WebSeats {
	readonly #origins = new Map<string, Origin>();
	readonly #host: OwnerAppOptions;
	readonly #surface: string;
	readonly #team: string;
	#stopped = false;
	constructor(host: OwnerAppOptions) {
		this.#host = host;
		this.#surface = host.registry.surface;
		this.#team = host.agents.team.teamId ?? "";
	}
	dispose() {
		this.#stopped = true;
		for (const origin of this.#origins.values()) origin.retire();
	}
	issue(
		given: SurfaceApprovalInput,
		producer: TurnApproval["producer"],
	): TurnApproval | undefined {
		const host = this.#host;
		const { agents, identity, registry } = host;
		const { directory, team } = agents;
		const input = structuredClone(given);
		const { channel, speaker } = input;
		const room = roomOf(channel, [this.#surface]);
		const firing = input.kind === "schedule" ? input : undefined;
		if (
			this.#stopped ||
			!room ||
			(firing ? room.kind !== "agent" : room.kind !== input.kind) ||
			registry.isHostRoom(channel) ||
			team.owns(channel) !== room.kind ||
			speaker.tier !== "owner" ||
			!speaker.principalId?.trim() ||
			speaker.principalId === SYSTEM_PRINCIPAL ||
			!speaker.id?.trim()
		)
			return;
		if (
			input.kind !== "schedule" &&
			(!input.login?.provider || !input.login.subject)
		)
			return;
		if (
			firing &&
			(!firing.turnId?.trim() ||
				firing.occasion?.kind !== "schedule" ||
				!firing.occasion.proof.trim())
		)
			throw new PluginError("Missing schedule occurrence");
		const group =
			room.kind === "group" ? directory.group(room.name) : undefined;
		if (room.kind === "group" && group?.status !== "active") return;
		const members = new Map(
			(group?.members ?? [room.name]).map((name) => [
				name,
				directory.agent(name),
			]),
		);
		if (!group && isHelper(members.get(room.name))) return;
		const proof = crypto.randomUUID();
		const current = (name: string) => {
			const agent = members.get(name);
			return (
				!this.#stopped &&
				host.agents === agents &&
				agents.team === team &&
				agents.directory === directory &&
				host.identity === identity &&
				host.registry === registry &&
				registry.surface === this.#surface &&
				team.teamId === this.#team &&
				!registry.isHostRoom(channel) &&
				team.owns(channel) === room.kind &&
				(!group ||
					(directory.group(room.name) === group &&
						group.status === "active" &&
						group.members.includes(name))) &&
				agent?.status === "active" &&
				!isHelper(agent) &&
				directory.agent(name) === agent
			);
		};
		let begun = false;
		const binding: TurnApproval = {
			proof,
			producer: {
				begin: (locator) => {
					if (
						this.#stopped ||
						locator.proof !== proof ||
						!locator.turnId.trim() ||
						this.#origins.has(locator.turnId) ||
						(input.kind !== "group" && begun) ||
						(firing && locator.turnId !== firing.turnId) ||
						!isDeepStrictEqual(locator.occasion, firing?.occasion)
					)
						throw new PluginError("Invalid Web approval origin");
					begun = true;
					const { turnId } = locator;
					const login =
						input.kind === "schedule"
							? speaker.id
							: `${input.login?.provider}:${input.login?.subject}`;
					const watch = identity.watchRevocations?.(
						speaker.principalId,
						login,
						speaker.tier,
					);
					if (!watch) throw new PluginError("Missing Web requester watch");
					const retire = () => {
						clearTimeout(timer);
						this.#origins.delete(turnId);
						watch.close();
					};
					// The same round may return to a seat. Pin each run separately,
					// including occurrences with no native prompt to close.
					const timer = setTimeout(retire, 24 * 3_600_000);
					timer.unref?.();
					this.#origins.set(turnId, {
						input,
						proof,
						published: new Map(),
						current: (name) => !watch.veto() && current(name),
						retire,
					});
					try {
						return producer.begin({ ...locator, proof });
					} catch (error) {
						retire();
						throw error;
					}
				},
			},
		};
		if (firing)
			binding.validateSchedule = async () =>
				current(room.name) &&
				(await identity.tierOf(speaker.principalId)) === "owner" &&
				current(room.name);
		return Object.freeze(binding);
	}
	#match(call: ManagedCall) {
		const origin = this.#origins.get(call.turnId);
		if (
			!origin ||
			origin.proof !== call.proof ||
			!call.agent ||
			call.agent.task ||
			call.kind !== "owner" ||
			call.origin !== undefined ||
			call.provenance !== undefined ||
			call.agent.session !== call.session
		)
			return;
		const { input } = origin;
		if (
			input.channel !== call.channel ||
			!isDeepStrictEqual(input.speaker, call.speaker) ||
			!origin.current(call.agent.name) ||
			(input.kind === "group") !== (call.agent.group !== undefined) ||
			(input.kind === "schedule"
				? call.turnId !== input.turnId ||
					!isDeepStrictEqual(call.occasion, input.occasion)
				: call.occasion !== undefined) ||
			call.conversation.visibility !== "shared"
		)
			return;
		return origin;
	}
	resolve(call: ManagedCall) {
		if (!this.#match(call)) return;
		return {
			generation: JSON.stringify([
				this.#team,
				call.proof,
				call.turnId,
				call.session,
			]),
			policy: "web-room:1",
			requesterPrincipalId: call.speaker.principalId,
			rebind: false,
		};
	}
	/** Keep the transaction's synchronous veto through handoff and native replay. */
	visible(call: ManagedCall) {
		return (
			this.#match(call)?.published.get(call.occurrence)?.current() === true
		);
	}
	async lock(tx: TransactionSQL, call: ManagedCall, event?: ManagedCheck) {
		const origin = this.#match(call);
		if (!origin) return;
		const { input } = origin;
		const { agents, sourceVeto } = this.#host;
		const grant = await agents.lockWorkSource?.(tx, {
			ownerId: input.speaker.principalId,
			identity: input.kind === "schedule" ? null : (input.login ?? null),
			definition: null,
		});
		if (!grant || !sourceVeto || !this.#match(call)) return;
		const veto = await sourceVeto(call.channel, tx);
		if (veto() || !this.#match(call)) return;
		const seat = await agents.approvalSeat?.(tx, call);
		if (!seat) return;
		const id = call.occurrence;
		const current = () =>
			this.#match(call) === origin &&
			!veto() &&
			seat.current() &&
			(event?.kind === "auto" ||
				origin.published.get(id)?.generation === seat.generation);
		if (event?.kind === "publish" && !origin.published.has(id))
			origin.published.set(id, { generation: seat.generation, current });
		if (current()) return current;
	}
}
