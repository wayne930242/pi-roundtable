import type { TransactionSQL } from "bun";
import type { BackgroundTurn } from "../contract/channels.ts";
import type {
	SurfaceApprovalInput,
	TurnApproval,
} from "../contract/surface.ts";
import type {
	ConversationRecord,
	ConversationRegistry,
} from "../conversations/conversation-registry.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { parseIdentity } from "../identity/actor-facts.ts";
import type { IdentityService } from "../identity/identity-service.ts";
import { lockOwner } from "../identity/owner-lock.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type { Speaker } from "../identity/speakers.ts";
import { PluginError } from "../kernel/errors.ts";
import type {
	ManagedAccess,
	ManagedAdmission,
	ManagedApprovals,
	ManagedCall,
	ManagedCheck,
	ManagedOrigin,
	ManagedRef,
} from "../plugin-api/managed-approvals.ts";
import type { PluginContext } from "../plugin-api/plugin.ts";
import { AGENTS, CONVERSATIONS } from "../plugin-api/services.ts";
import { PERSONAL_TARGET } from "../shared/personal-target.ts";
import type { DiscordConnection } from "./connection.ts";
import type { CommandGuard } from "./interaction-module.ts";
import { PrivateReplies } from "./managed-replies.ts";

export interface OwnerScheduleOptions {
	principalId: string;
	/** Exact name of the authenticated Web adapter. */
	webSurface: string;
	tools: readonly string[];
	/** A synchronous veto, e.g. when a different claim has taken the DM. */
	active(channel: ChannelKey): boolean;
}

/** Contribute this service to start and stop with the owner claim. */
export interface OwnerSchedules {
	name: string;
	start(): Promise<void>;
	stop(): Promise<void>;
	accepts(turn: BackgroundTurn): boolean;
	begin(turn: BackgroundTurn): Promise<ManagedOrigin>;
	/** Pass the returned array itself to the original reply, once after commit. */
	reply(origin: ManagedOrigin): readonly ManagedRef[] | undefined;
}
interface Ports {
	ownerId: string;
	identity: IdentityService;
	context: Pick<PluginContext, "services" | "directChannels">;
	connection: Pick<DiscordConnection, "ownerChannel" | "channelInfo">;
	guard: Pick<CommandGuard, "allows">;
}
type Firing = Extract<SurfaceApprovalInput, { kind: "schedule" }>;
type Binding = TurnApproval & { validateSchedule(): Promise<boolean> };
const source = "discord.owner.schedule";
const unavailable = () =>
	new PluginError("No verified owner schedule in this private conversation");

/** The native capability names a single turn as well as one operation. No other
 * Discord adapter, copied reply or caller-provided ref can stand in for it. */
export class OwnerScheduleCards implements OwnerSchedules {
	readonly name = source;
	readonly #options: OwnerScheduleOptions;
	readonly #ports: Ports;
	readonly #registered = new WeakMap<
		TurnApproval["producer"],
		{ binding: Binding; input: Firing }
	>();
	readonly #origins = new WeakMap<ManagedOrigin, Firing>();
	readonly #native = new WeakMap<
		ManagedAdmission,
		{ input: Firing; key: ManagedRef }
	>();
	#registry?: ConversationRegistry;
	#producer?: TurnApproval["producer"];
	#dm?: ChannelKey;
	readonly replies: PrivateReplies;
	constructor(ports: Ports, options: OwnerScheduleOptions) {
		const { principalId, webSurface, tools, active } = options;
		if (
			!principalId?.trim() ||
			principalId === SYSTEM_PRINCIPAL ||
			!webSurface?.trim() ||
			webSurface === "discord" ||
			!tools?.length ||
			typeof active !== "function" ||
			!ports.identity
		)
			throw unavailable();
		this.#options = { ...options, tools: [...tools] };
		this.#ports = ports;
		this.replies = new PrivateReplies(ports.ownerId, (input, key) => {
			const admission = Object.freeze({
				surface: "discord",
				principalId,
				identity: ports.ownerId,
				current: () => this.#active(input.channel),
			});
			this.#native.set(admission, { input, key });
			return admission;
		});
	}
	preflight() {
		const { services } = this.#ports.context;
		const approvals = services.get(AGENTS).runtime.managedApprovals;
		this.#registry = services.get(CONVERSATIONS);
		if (!approvals || !this.#registry.lock) throw unavailable();
		this.#register(approvals);
	}
	#register(approvals: ManagedApprovals) {
		approvals.adapter("discord", (a) => this.#native.has(a));
		this.#producer = approvals.register({
			name: source,
			version: 1,
			tools: this.#options.tools,
			resolve: (call) =>
				this.#matches(call)
					? {
							generation: call.proof,
							policy: source,
							requesterPrincipalId: this.#options.principalId,
							rebind: false,
						}
					: undefined,
			check: (tx, call, event) => this.#check(tx, call, event),
		});
		this.replies.connect(approvals);
	}
	async start() {
		const dm = await this.#ports.connection.ownerChannel();
		if (
			!this.#producer ||
			!/^discord:\d{17,20}$/.test(dm) ||
			!(await this.#direct(dm))
		)
			throw unavailable();
		this.#dm = dm;
	}
	async stop() {
		this.#dm = undefined;
		await this.replies.close();
	}
	#active(channel: ChannelKey) {
		return this.#dm === channel && this.#options.active(channel) === true;
	}
	async #direct(channel: ChannelKey) {
		const { connection, guard, ownerId } = this.#ports;
		return (
			(await connection.ownerChannel()) === channel &&
			(await connection.channelInfo(channel.slice(8)))?.kind === "dm" &&
			(await guard.allows({ user: { id: ownerId } }))
		);
	}
	#owner(speaker?: Speaker) {
		return (
			speaker?.tier === "owner" &&
			speaker.principalId === this.#options.principalId &&
			speaker.id === this.#ports.ownerId
		);
	}
	#record(record: ConversationRecord | undefined, channel: ChannelKey) {
		return (
			record?.key === channel &&
			record.kind === "owner" &&
			record.surface === "discord" &&
			record.visibility === "private" &&
			record.principalId === this.#options.principalId
		);
	}
	async #validate(input: Firing) {
		const { channel, speaker } = input;
		const { identity, context, ownerId } = this.#ports;
		const id = this.#options.principalId;
		if (!this.#active(channel) || !this.#owner(speaker)) return false;
		const provider = context.directChannels
			.providers()
			.find((p) => p.name === "discord" && (p.surface ?? p.name) === "discord");
		if (
			(await provider?.reaches(id)) !== channel ||
			!(await this.#direct(channel))
		)
			return false;
		const verified = await identity.speakerFor(id, speaker.tier);
		if (
			verified.principalId !== id ||
			verified.tier !== speaker.tier ||
			(await identity.principalOf(`discord:${ownerId}`)) !== id ||
			(await identity.tierOf(id)) !== "owner"
		)
			return false;
		const [people, links, owners, record] = await Promise.all([
			identity.list(),
			identity.identities(id),
			identity.owners(),
			this.#registry?.get(channel),
		]);
		return (
			this.#active(channel) &&
			this.#record(record, channel) &&
			people.some((p) => p.id === id && !p.disabled) &&
			owners.some((p) => p.id === id && !p.disabled) &&
			links.some(
				(link) =>
					link.principalId === id &&
					link.provider === "discord" &&
					link.subject === ownerId,
			)
		);
	}
	#proof({
		channel,
		speaker,
		turnId,
		occasion,
	}: Pick<Firing, "channel" | "speaker" | "turnId" | "occasion">) {
		return JSON.stringify([
			channel,
			speaker.principalId,
			speaker.id,
			speaker.tier,
			turnId,
			occasion.proof,
		]);
	}
	readonly approvals = (given: SurfaceApprovalInput): Binding | undefined => {
		if (given.kind !== "schedule") return;
		if (!this.#dm) throw unavailable();
		if (given.channel !== this.#dm) return;
		const input = structuredClone(given);
		const producer = this.#producer;
		if (
			!producer ||
			!this.#owner(input.speaker) ||
			!input.turnId.trim() ||
			input.occasion?.kind !== "schedule" ||
			!input.occasion.proof.trim() ||
			!this.#active(input.channel)
		)
			throw unavailable();
		const proof = this.#proof(input);
		let validated = false;
		let used = false;
		const binding: Binding = {
			proof,
			originalReply: true,
			validateSchedule: async () => {
				validated = false;
				validated = await this.#validate(input);
				return validated;
			},
			producer: Object.freeze({
				begin: (locator: Parameters<typeof producer.begin>[0]) => {
					if (
						used ||
						!validated ||
						!this.#active(input.channel) ||
						locator.proof !== proof ||
						locator.turnId !== input.turnId ||
						locator.occasion?.kind !== "schedule" ||
						locator.occasion.proof !== input.occasion.proof
					)
						throw unavailable();
					used = true;
					const origin = producer.begin({
						turnId: input.turnId,
						occasion: input.occasion,
						proof,
					});
					this.#origins.set(origin, input);
					return origin;
				},
			}),
		};
		this.#registered.set(binding.producer, { binding, input });
		return Object.freeze(binding);
	};
	#binding(turn: BackgroundTurn) {
		const { approval, speaker, author } = turn;
		if (
			!approval ||
			!speaker ||
			!this.#active(turn.channel) ||
			turn.target !== PERSONAL_TARGET.name ||
			turn.report ||
			turn.provenance ||
			!this.#owner(speaker) ||
			author.id !== speaker.id ||
			author.principalId !== speaker.principalId ||
			turn.tier !== speaker.tier
		)
			return;
		const known = this.#registered.get(approval.producer);
		if (!known) return;
		const { input, binding } = known;
		if (
			turn.turnId === input.turnId &&
			turn.channel === input.channel &&
			approval.occasion?.kind === "schedule" &&
			approval.occasion.proof === input.occasion.proof &&
			approval.proof === binding.proof &&
			approval.originalReply === true &&
			"validateSchedule" in approval &&
			approval.validateSchedule === binding.validateSchedule
		)
			return binding;
	}
	accepts(turn: BackgroundTurn) {
		return !!this.#binding(turn);
	}
	async begin(turn: BackgroundTurn) {
		const binding = this.#binding(turn);
		if (
			!binding ||
			!(await binding.validateSchedule()) ||
			binding !== this.#binding(turn)
		)
			throw unavailable();
		return binding.producer.begin({
			turnId: turn.turnId,
			proof: binding.proof,
			occasion: turn.approval?.occasion,
		});
	}
	reply(origin: ManagedOrigin) {
		const input = this.#origins.get(origin);
		if (!input) return;
		this.#origins.delete(origin);
		return this.replies.handoff(input, origin.published?.() ?? []);
	}
	#matches(call: ManagedCall) {
		const { channel, speaker, turnId, occasion } = call;
		return (
			this.#active(channel) &&
			this.#owner(speaker) &&
			call.session === channel &&
			call.kind === "owner" &&
			!call.agent &&
			call.origin === undefined &&
			call.provenance === undefined &&
			call.conversation.visibility === "private" &&
			call.conversation.principalId === speaker.principalId &&
			occasion?.kind === "schedule" &&
			call.proof ===
				this.#proof({
					channel,
					speaker,
					turnId,
					occasion: { kind: "schedule", proof: occasion.proof },
				})
		);
	}
	async #check(
		tx: TransactionSQL,
		call: ManagedCall,
		event: ManagedCheck,
	): Promise<ManagedAccess | undefined> {
		const { admission, key } = event;
		const { channel, speaker } = call;
		const { principalId, webSurface } = this.#options;
		const current = () =>
			this.#matches(call) && (!admission || admission.current());
		if (!current() || (admission && admission.principalId !== principalId))
			return;
		if (admission) {
			if (admission.surface === webSurface) {
				const identity = parseIdentity(admission.identity);
				if (!identity || !(await lockOwner(tx, principalId, identity))) return;
			} else {
				const native = this.#native.get(admission);
				if (
					!native ||
					!key ||
					key.ref !== native.key.ref ||
					key.generation !== native.key.generation ||
					this.#proof(native.input) !== call.proof ||
					admission.identity !== speaker.id
				)
					return;
			}
		} else if (event.kind !== "publish" && event.kind !== "auto") return;
		if (
			!(await this.#direct(channel)) ||
			!(await lockOwner(tx, principalId, {
				provider: "discord",
				subject: speaker.id,
			})) ||
			!this.#record(await this.#registry?.lock?.(tx, channel), channel) ||
			!current()
		)
			return;
		if (!admission) return { current };
		// Only an enabled linked owner in the original private DM passes the
		// source's guard. The runtime still intersects the operation's audience.
		return {
			current,
			actor: { ...speaker, id: admission.identity },
			read: true,
			decide: true,
			stop: true,
		};
	}
}
