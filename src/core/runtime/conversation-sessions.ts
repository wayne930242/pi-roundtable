import { mkdirSync } from "node:fs";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { ownerAttachmentDir } from "../attachments/attachment-dir.ts";
import type {
	ChannelKey,
	PendingConfirmation,
} from "../domain/conversation.ts";
import { AgentRunError } from "../domain/errors.ts";
import type { ThinkingLevel } from "../domain/models.ts";
import type { TurnConversation, TurnRequest } from "../domain/ports.ts";
import { isTaskChannel } from "../domain/task-channel.ts";
import type { HoldContext } from "../plugin-api/holds.ts";
import { runnerGate } from "../runner/runner-session.ts";
import type { RunnerBinding } from "../runner/runner-tools.ts";
import { ConfirmationGate, unexpired } from "./extensions/confirmation-gate.ts";
import { orderedConfirmations } from "./pending-confirmation-store.ts";
import { PromptSlot } from "./prompt-slot.ts";
import type {
	AgentSessions,
	ChannelSession,
	PiAgentRuntimeOptions,
} from "./runtime-types.ts";
import { revisionsKey, skillsKey } from "./runtime-types.ts";
import {
	conversationChanged,
	namedConversation,
	sessionConversation,
} from "./session-conversation.ts";
import type { SessionFactory } from "./session-factory.ts";
import {
	historyMessages,
	historyScope,
	scopedHistory,
} from "./session-scope.ts";
import type { ToolTiers } from "./tool-tiers.ts";

type AgentMessage = AgentSession["messages"][number];

/** The persona and runner selection, never the speaker's tier. */
export function conversationKind(request?: Pick<TurnRequest, "kind">) {
	return request?.kind ?? "owner";
}

/** The open sessions of a runtime's conversations and what is held for each of them. */
export class ConversationSessions {
	readonly #options: PiAgentRuntimeOptions;
	readonly confirmations: PiAgentRuntimeOptions["confirmations"];
	readonly #factory: SessionFactory;
	readonly #tiers: ToolTiers;
	readonly #sessions = new Map<ChannelKey, Promise<ChannelSession>>();
	readonly #opening = new Map<ChannelKey, Promise<ConfirmationGate>>();
	/** A gate can outlive its Pi session, but not the workspace it judged calls in. */
	readonly #gates = new Map<
		ChannelKey,
		{ gate: ConfirmationGate; runner: string | undefined }
	>();
	/**
	 * What the store held for a conversation that has no gate yet, once read: a host asks what is
	 * pending before the conversation's first turn after a restart, which builds its gate.
	 */
	readonly #restored = new Map<ChannelKey, PendingConfirmation | undefined>();
	/** Each conversation's way to ask the owner during its current turn. */
	readonly #slots = new Map<ChannelKey, PromptSlot>();
	/** Each conversation's level the judge picked for its last turn, kept while the judge is unsure. */
	readonly judged = new Map<ChannelKey, ThinkingLevel>();
	/** Each conversation's context use after its latest turn, for the agent dashboard. */
	readonly usage = new Map<
		ChannelKey,
		{ tokens: number | null; contextWindow: number }
	>();

	constructor(
		options: PiAgentRuntimeOptions,
		factory: SessionFactory,
		tiers: ToolTiers,
	) {
		this.#options = options;
		this.confirmations = orderedConfirmations(options.confirmations);
		this.#factory = factory;
		this.#tiers = tiers;
	}

	/** The held actions of a conversation whose gate is open, or that `held` has restored from the store. */
	pending(channel: ChannelKey): PendingConfirmation | undefined {
		const gate = this.#gates.get(channel)?.gate;
		return gate ? gate.pending() : unexpired(this.#restored.get(channel));
	}

	/**
	 * The conversation's held actions, restored from the store the first time they are asked for
	 * after a restart. Builds neither a gate nor a session: a gate's flavour follows the turn that
	 * first needs it, an agent's or not, and only the turn knows which.
	 */
	async held(key: ChannelKey): Promise<PendingConfirmation | undefined> {
		if (!this.#gates.has(key) && !this.#restored.has(key)) {
			const stored = await this.confirmations.load(key);
			// A turn may have built the gate while the store was read; its held actions are the later ones.
			if (!this.#gates.has(key)) this.#restored.set(key, stored);
		}
		return this.pending(key);
	}

	/** Disposes every open session. */
	dispose(): void {
		// A withdrawal after this must not touch what a later runtime keeps for the same conversations.
		this.#opening.clear();
		for (const { gate } of this.#gates.values()) gate.abandon();
		for (const pending of this.#sessions.values()) {
			void pending.then((current) => current.dispose()).catch(() => undefined);
		}
		this.#sessions.clear();
	}

	/**
	 * One gate per conversation, restored from the store the first time it is used. An agent's
	 * gate also judges its shell and file tools against the shared workspace; the gate of a
	 * conversation the runner serves judges them against its workspace there, at the runner's tiers.
	 */
	async gate(
		key: ChannelKey,
		agent: boolean,
		runner?: RunnerBinding,
	): Promise<ConfirmationGate> {
		const cached = this.#gates.get(key)?.gate ?? this.#opening.get(key);
		if (cached) return cached;
		// SessionFactory captures the gate in the tool context. Concurrent cold reads
		// must share that instance, and a reset must fence a load still in flight.
		const open = async () => {
			const agents = agent ? this.#options.agents : undefined;
			const inRunner = runner ? runnerGate(runner, this.#tiers) : undefined;
			const gate = new ConfirmationGate(
				this.#factory.link().holds,
				this.#options.owner,
				await this.confirmations.load(key),
				{
					...(inRunner?.context ?? this.#hostContext(agents)),
					...(this.#options.autonomy?.yolo.allow.includes("shell.query")
						? { bashEffects: true }
						: {}),
				},
				inRunner?.tiers ?? this.#tiers,
				// Owner sessions have no shell workspace but still send files from their own directory.
				runner?.workspace ??
					(agents ? agents.workDir : this.#factory.cwd(undefined)),
				undefined,
				// A disabled principal cannot approve, so it is not named as one who can.
				async (id) => {
					const principal = await this.#options.principalOf?.(id);
					return principal && !principal.disabled
						? principal.displayName
						: undefined;
				},
			);
			if (this.#opening.get(key) !== opening)
				throw new AgentRunError(
					"The conversation was reset during restoration",
				);
			// A plugin's withdrawal of a held call is kept across a restart, unless the conversation was dropped since.
			const own = gate;
			gate.onHeldChange = (held) => {
				if (this.#gates.get(key)?.gate !== own) return;
				this.confirmations
					.save(key, held)
					.catch((error: unknown) =>
						this.#options.logger.error(
							{ channel: key, err: error },
							"held actions not saved",
						),
					);
			};
			this.#gates.set(key, { gate, runner: runner?.conversation });
			this.#restored.delete(key);
			return gate;
		};
		const opening: Promise<ConfirmationGate> = open();
		this.#opening.set(key, opening);
		try {
			return await opening;
		} finally {
			if (this.#opening.get(key) === opening) this.#opening.delete(key);
		}
	}

	ownsGate(key: ChannelKey, gate: ConfirmationGate, runner?: RunnerBinding) {
		const cached = this.#gates.get(key);
		return cached?.gate === gate && cached.runner === runner?.conversation;
	}

	/** What an agent's gate judges on the host; a chat-only host's agents have no shell, so none. */
	#hostContext(agents: AgentSessions | undefined): HoldContext {
		return agents && this.#options.agentTools !== "chat-only"
			? {
					workspace: agents.workDir,
					...(agents.scratchDir ? { scratchDir: agents.scratchDir } : {}),
				}
			: {};
	}

	slot(key: ChannelKey): PromptSlot {
		let slot = this.#slots.get(key);
		if (!slot) {
			slot = new PromptSlot();
			this.#slots.set(key, slot);
		}
		return slot;
	}

	/**
	 * The conversation's session, created on first use. `request` says what a new one is for:
	 * an agent session gets the agent tools; absent, an owner channel's session is opened.
	 */
	session(
		key: ChannelKey,
		request?: Pick<TurnRequest, "channel" | "agent" | "kind" | "conversation">,
	): Promise<ChannelSession> {
		let pending = this.#sessions.get(key);
		if (!pending) {
			const sessionDir = this.#factory.sessionDir(key);
			mkdirSync(sessionDir, { recursive: true });
			const channel = request?.channel ?? key;
			const agent = request?.agent;
			pending = (async () => {
				const conversation = await sessionConversation(
					key,
					request,
					this.#options,
				);
				// A history of another scope is archived, never replayed, and what it held goes with it,
				// after a restart too: no one approves, or reads, an action held for someone else.
				const { history, archived } = scopedHistory(
					sessionDir,
					this.#factory.cwd(agent),
					conversation,
				);
				if (archived > 0) {
					this.#options.logger.info(
						{ channel: key, archived },
						"the conversation serves someone else now; its earlier history was archived",
					);
					this.#opening.delete(key);
					this.#gates.delete(key);
					this.#restored.delete(key);
					await this.confirmations.save(key, undefined);
				}
				const home = agent?.home ?? channel;
				const kind = conversationKind(request);
				const runner = this.#placeOf(key, request);
				// A sleeping task has no open session for the usual change-of-place check.
				const cached = this.#gates.get(key);
				if (agent?.task && cached && cached.runner !== runner?.conversation)
					await this.#forgetGate(key);
				return this.#factory.create(
					home,
					history,
					await this.gate(key, agent !== undefined, runner),
					this.slot(key),
					ownerAttachmentDir(this.#options.dataDir, channel),
					agent,
					kind,
					conversation,
				);
			})();
			pending.catch(() => {
				if (this.#sessions.get(key) === pending) this.#sessions.delete(key);
			});
			this.#sessions.set(key, pending);
		}
		return pending;
	}

	/** Pi filters even a dedicated session directory by cwd. Cold task reads have no turn scope. */
	#historyCwd(key: ChannelKey): string {
		const agents = this.#options.agents;
		return isTaskChannel(key) && agents
			? agents.workDir
			: this.#factory.cwd(undefined);
	}

	/**
	 * Whom the conversation serves at this turn: as the turn names it, else as the host records it
	 * now, read at every turn so a record changed while the session is open counts; else as its open
	 * session was made for, or its history records, so a conversation nothing names carries on as it
	 * was, after a restart too; else shared.
	 */
	async conversation(
		key: ChannelKey,
		request: Pick<TurnRequest, "agent" | "conversation">,
	): Promise<TurnConversation> {
		const named = await namedConversation(key, request, this.#options);
		if (named) return named;
		const open = this.#sessions.get(key);
		if (open) return (await open).conversation;
		return (
			historyScope(this.#factory.sessionDir(key), this.#historyCwd(key)) ?? {
				visibility: "shared",
			}
		);
	}

	/**
	 * The conversation's session for the turn: rebuilt with its history when its session tools or
	 * skills changed, and made anew, with nothing held for it, when the conversation serves someone
	 * else than it was made for, its history archived rather than replayed.
	 */
	async #freshSession(
		key: ChannelKey,
		request: TurnRequest,
		open: () => Promise<ChannelSession>,
	): Promise<ChannelSession> {
		const channelSession = await open();
		if (
			conversationChanged(channelSession.conversation, request.conversation)
		) {
			this.#options.logger.info(
				{ channel: key },
				"the conversation's scope changed; starting an isolated session",
			);
			await this.forget(key);
			return open();
		}
		// Where the runner runs an agent's tools moved (a temp knight's origin is gone, say): the
		// session and its gate are made anew there, keeping the history; what was held is dropped,
		// as it was judged, and would run, in the place it left. Another kind's place is its kind's,
		// fixed with the session.
		if (
			request.agent !== undefined &&
			channelSession.runner?.conversation !==
				this.#placeOf(key, request)?.conversation
		) {
			this.#options.logger.info(
				{ channel: key },
				"the conversation's place in the runner changed; starting its session there",
			);
			// If disposal throws, keep the old place visible so a retry still resets its gate.
			const closing = channelSession.dispose();
			this.#sessions.delete(key);
			if (closing) await closing;
			await this.#forgetGate(key);
			return open();
		}
		const stale = this.#staleReason(channelSession, request);
		if (!stale) return channelSession;
		this.#options.logger.info(
			{ channel: key },
			`${stale}; rebuilding the session`,
		);
		const closing = channelSession.dispose();
		this.#sessions.delete(key);
		if (closing) await closing;
		return open();
	}

	/** Where the runner runs the tools of the conversation's session for this request; undefined on the host. */
	#placeOf(
		key: ChannelKey,
		request?: Pick<TurnRequest, "channel" | "agent" | "kind">,
	): RunnerBinding | undefined {
		const agent = request?.agent;
		return this.#factory.runnerFor(
			agent,
			conversationKind(request),
			agent?.home ?? request?.channel ?? key,
		);
	}

	/** Why a cached session must be rebuilt, keeping its history, before this turn; undefined when it is current. */
	#staleReason(
		channelSession: ChannelSession,
		request: TurnRequest,
	): string | undefined {
		if (channelSession.revisions !== revisionsKey(this.#factory.plan))
			return "session tools changed";
		if (
			channelSession.skills !== skillsKey(this.#factory.skillsOf(request.agent))
		)
			return "skills changed";
		return undefined;
	}

	/**
	 * The messages of a conversation's history: its open session's, or else read from its files
	 * without opening one, so reading them fixes no scope; none when they were recorded, or its open
	 * session was made, for someone else than the conversation serves now.
	 */
	async messages(key: ChannelKey): Promise<readonly AgentMessage[]> {
		const now = await this.conversation(key, {});
		const open = this.#sessions.get(key);
		if (open) {
			const { conversation, session } = await open;
			return conversationChanged(conversation, now) ? [] : session.messages;
		}
		return historyMessages(
			this.#factory.sessionDir(key),
			this.#historyCwd(key),
			now,
		);
	}

	/**
	 * A turn borrows exactly one cache entry. Task turns return it on every exit, after wrap-up;
	 * the abort guard can take it first when it has to dispose of a stuck session itself.
	 * Neither path forgets the gate, usage, thinking choice or history.
	 */
	forTurn(key: ChannelKey, request: TurnRequest) {
		let entry: Promise<ChannelSession> | undefined;
		const open = () => {
			entry = this.session(key, request);
			return entry;
		};
		let closing: Promise<void> | undefined;
		const dispose = () => {
			if (!entry || this.#sessions.get(key) !== entry) return;
			this.#sessions.delete(key);
			closing = entry
				.then((current) => current.dispose())
				.catch((error: unknown) => {
					this.#options.logger.warn(
						{ channel: key, err: error },
						"session cleanup failed",
					);
				});
		};
		return {
			channelSession: this.#freshSession(key, request, open),
			abortable: (session: AgentSession) => ({
				abort: () => session.abort(),
				dispose,
			}),
			[Symbol.asyncDispose]: async () => {
				if (request.agent?.task) dispose();
				await closing;
			},
		};
	}

	async #forgetGate(key: ChannelKey): Promise<void> {
		this.#opening.delete(key);
		this.#gates.get(key)?.gate.abandon();
		this.#gates.delete(key);
		this.#restored.delete(key);
		await this.confirmations.save(key, undefined);
	}

	/** Drops the open session and everything held for the conversation, leaving its files. */
	// pi-lens-ignore: mixed-async-styles — disposal failures of a dropped session are swallowed in a chain on purpose
	async forget(channel: ChannelKey): Promise<void> {
		const pending = this.#sessions.get(channel);
		this.#sessions.delete(channel);
		await pending?.then((current) => current.dispose()).catch(() => undefined);
		this.#slots.delete(channel);
		this.usage.delete(channel);
		this.judged.delete(channel);
		await this.#forgetGate(channel);
	}
}
