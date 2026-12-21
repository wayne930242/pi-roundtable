import { isDeepStrictEqual } from "node:util";
import type {
	AgentSession,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { campaignTools } from "../domain/campaign-tools.ts";
import {
	planOrder,
	type SessionPlan,
	type SessionTool,
} from "../domain/sessions.ts";
import type {
	ManagedBinding,
	ManagedCall,
	ManagedSource,
	ManagedTool,
} from "../plugin-api/managed-approvals.ts";
import { InvalidOperation } from "./approval-record.ts";
import { OriginalCalls } from "./extensions/exact-auto.ts";
import { campaignPlan } from "./managed-campaign.ts";
import type { PersonalReservations } from "./managed-reservations.ts";
import type { ChannelSession } from "./runtime-types.ts";

type ActiveTool = AgentSession["agent"]["state"]["tools"][number];

interface Declaration {
	owner: SessionTool;
	snapshot: SessionTool["snapshot"];
	path: string;
	version: number;
	rules: readonly string[];
	spec: ManagedTool;
	bind: ManagedTool["bind"];
}

/** A required name on a different extension is not proof of this registration. */
function declaration(plan: SessionPlan, name: string): Declaration | undefined {
	const owners = planOrder(plan).filter(
		(tool) => tool.managed && Object.hasOwn(tool.managed, name),
	);
	const owner = owners[0];
	const spec = owner?.managed?.[name];
	if (
		owners.length !== 1 ||
		!owner ||
		!spec ||
		!Number.isSafeInteger(spec.version) ||
		spec.version < 1 ||
		typeof spec.bind !== "function" ||
		!owner.snapshot().requiredTools?.includes(name)
	)
		return;
	const { holdRule, holdRules } = spec;
	if (
		holdRules !== undefined &&
		(holdRule !== undefined ||
			!Array.isArray(holdRules) ||
			holdRules.length < 2)
	)
		return;
	const names =
		holdRules === undefined
			? [holdRule === undefined ? `tool:${name}` : holdRule]
			: [...holdRules];
	if (
		new Set(names).size !== names.length ||
		names.some((id) => typeof id !== "string" || !id.trim() || id.includes("."))
	)
		return;
	return {
		owner,
		snapshot: owner.snapshot,
		path: `<inline:${owner.name}>`,
		version: spec.version,
		rules: Object.freeze(names),
		spec,
		bind: spec.bind,
	};
}

/** Pi preserves active tool order across selections, so compare membership. */
export function activeSelection(
	session: AgentSession,
	selected: readonly string[],
) {
	const active = new Set(session.getActiveToolNames());
	return (
		active.size === selected.length &&
		selected.every((name) => active.has(name))
	);
}

export interface RegisteredSource extends ManagedSource {
	campaign: ReturnType<typeof campaignPlan>;
	resolve(call: ManagedCall): ManagedBinding | undefined;
	registration(tool: string): Declaration | undefined;
}

/** Resolve only after host linking. Pin one owner per name across every source. */
export class ManagedTools {
	readonly #bound = new Map<string, Declaration>();
	readonly #campaigns = new Map<
		string,
		NonNullable<RegisteredSource["campaign"]>
	>();
	readonly #plan: () => SessionPlan;
	constructor(plan: () => SessionPlan) {
		this.#plan = plan;
	}
	settled(source: string, cs: ChannelSession, stamp: string) {
		return this.#campaigns.get(source)?.settled(cs, stamp);
	}
	registration = (name: string) => {
		const expected = this.#bound.get(name);
		const live = declaration(this.#plan(), name);
		if (
			expected &&
			live &&
			expected.owner === live.owner &&
			expected.snapshot === live.snapshot &&
			expected.path === live.path &&
			expected.version === live.version &&
			isDeepStrictEqual(expected.rules, live.rules) &&
			expected.spec === live.spec &&
			expected.bind === live.bind
		)
			return expected;
	};
	coverage() {
		return Object.freeze(
			[...this.#bound.keys()].filter((name) => this.registration(name)),
		);
	}
	register(source: ManagedSource): RegisteredSource {
		const tools = Object.freeze([...source.tools]);
		const entries = tools.map((name) => {
			const proof = this.#bound.has(name)
				? this.registration(name)
				: declaration(this.#plan(), name);
			if (!proof) throw new InvalidOperation();
			return [name, proof] as const;
		});
		const origin = source.resolve.bind(source);
		const campaign = campaignPlan(source, this.#plan);
		if (campaign) this.#campaigns.set(source.name, campaign);
		const registered = Object.freeze({
			campaign,
			name: source.name,
			version: source.version,
			tools,
			registration: this.registration,
			resolve: (call: ManagedCall) => {
				const tool = this.registration(call.tool);
				if (!tool || !tools.includes(call.tool)) return;
				const facts = origin(structuredClone(call));
				const bound = tool.bind.call(tool.spec, structuredClone(call));
				if (!facts || !bound?.target?.trim() || !bound.provider?.trim()) return;
				return { ...facts, target: bound.target, provider: bound.provider };
			},
			check: source.check.bind(source),
			waiting: source.waiting?.bind(source),
			grace: source.grace?.bind(source),
			enqueue: source.enqueue?.bind(source),
		});
		for (const [name, proof] of entries) this.#bound.set(name, proof);
		return registered;
	}
}

/** Pi can replace its registered definition and rebuild active wrappers without
 * changing sourceInfo.path. Remember what the owner's factory actually installed,
 * before any turn, not what happens to be active when a queued call resumes. */
export class ManagedInstallations {
	readonly original = new OriginalCalls();
	constructor(readonly reservations?: PersonalReservations) {}
	readonly #definitions = new Map<
		string,
		(session: AgentSession, owner: SessionTool) => boolean
	>();
	// Pi rebuilds *all* execution wrappers for an unrelated registration. Pin
	// each wrapper's executable by identity, never the first wrapper by name.
	readonly #executors = new WeakMap<ActiveTool, ActiveTool["execute"]>();
	observe(
		owner: SessionTool,
		original: ToolDefinition,
		installed: ToolDefinition,
	) {
		const { name, execute, prepareArguments } = original;
		// Turn-only extensions need the same identity witness but never a release wrapper.
		if (owner.managed && Object.hasOwn(owner.managed, name))
			installed.execute = this.original.wrap(
				name,
				installed.execute,
				this.reservations,
			);
		else if (campaignTools.tools.get(owner)?.name !== name) return;
		const scoped = installed.execute;
		if (this.#definitions.has(name)) {
			this.#definitions.set(name, () => false);
			return;
		}
		this.#definitions.set(
			name,
			(session, expected) =>
				owner === expected &&
				original.execute === execute &&
				original.prepareArguments === prepareArguments &&
				session.getToolDefinition(name) === installed &&
				installed.execute === scoped &&
				installed.prepareArguments === prepareArguments &&
				this.#intact(session, installed),
		);
	}
	pin(session: AgentSession) {
		for (const tool of session.agent.state.tools) {
			if (this.#definitions.has(tool.name))
				this.#executors.set(tool, tool.execute);
		}
	}
	#intact(session: AgentSession, installed: ToolDefinition) {
		const active = session.agent.state.tools.find(
			(entry) => entry.name === installed.name,
		);
		if (!active) return true;
		if (
			active.prepareArguments !== installed.prepareArguments ||
			active.parameters !== installed.parameters
		)
			return false;
		if (!this.#executors.has(active))
			this.#executors.set(active, active.execute);
		return this.#executors.get(active) === active.execute;
	}
	path(
		session: AgentSession,
		name: string,
		expected: Pick<Declaration, "path" | "owner">,
	) {
		const path = session.getAllTools().find((tool) => tool.name === name)
			?.sourceInfo.path;
		if (
			path === expected.path &&
			this.#definitions.get(name)?.(session, expected.owner)
		)
			return path;
	}
	verify(plan: SessionPlan, session: AgentSession) {
		for (const tool of planOrder(plan))
			for (const name of Object.keys(tool.managed ?? {})) {
				const expected = declaration(plan, name);
				if (
					!expected ||
					(session.getToolDefinition(name) &&
						!this.path(session, name, expected))
				)
					throw new InvalidOperation();
			}
	}
}
