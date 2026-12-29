import type { TurnConversation, TurnRequest } from "../domain/ports.ts";
import { isCheckChannel, isTodoChannel } from "../domain/task-channel.ts";
import {
	checkSupport,
	coordinatorSupport,
	todoSupport,
} from "../domain/todo-runtime.ts";
import type { OwnerIdentity } from "../identity/owner-identity.ts";
import type { ConfirmationGate } from "./extensions/confirmation-gate.ts";
import { loadsMemory } from "./extensions/private-memory.ts";
import { turnYolo } from "./extensions/yolo.ts";
import { recordMemoryTurn } from "./reader-history.ts";
import type { ChannelSession, PiAgentRuntimeOptions } from "./runtime-types.ts";
import { memoryReader } from "./session-conversation.ts";
import type { SessionFactory } from "./session-factory.ts";
import type { ToolTiers } from "./tool-tiers.ts";
import { turnTools } from "./turn-tools.ts";

/** Select at the speaker's tier and record memory use before the runtime publishes the turn. */
export async function selectTurn(
	request: TurnRequest,
	conversation: TurnConversation,
	channelSession: ChannelSession,
	gate: ConfirmationGate,
	factory: SessionFactory,
	tiers: ToolTiers,
	options: PiAgentRuntimeOptions,
) {
	const { session } = channelSession;
	const yolo = turnYolo(options, request);
	// What this turn's message may release: a held call that named approvers is theirs alone.
	let pending = request.confirmed
		? gate.releasable(request.speaker, request.confirmedCalls)
		: gate.pending();
	const reservations = channelSession.managed?.installations.reservations;
	if (reservations && request.confirmed && pending) {
		const calls = pending.calls;
		const permitted = await Promise.all(
			calls.map((call) => reservations.permitsCall(call, request.speaker)),
		);
		pending = { ...pending, calls: calls.filter((_, i) => permitted[i]) };
	}
	const tools = session.getAllTools();
	const registered = new Set(tools.map((tool) => tool.name));
	const isolated = isTodoChannel(request.channel);
	if (isolated && request.agent)
		coordinatorSupport.itemSignals.get(request.agent)?.throwIfAborted();
	// Pi keeps the first registration on a name clash. Do not select an
	// unrelated package's todo for the ledger, even if it loaded first.
	const todo = tools.find((tool) => tool.name === "todo");
	if (todo && (isolated || request.agent?.task)) {
		const ledger = factory.plan.tools.find((tool) =>
			todoSupport.tools.has(tool),
		);
		if (
			(isolated || ledger) &&
			(!ledger || todo.sourceInfo.path !== `<inline:${ledger.name}>`)
		)
			registered.delete("todo");
	}
	const check = tools.find((tool) => tool.name === "task_check");
	if (check) {
		const ledger = factory.plan.tools.find((tool) =>
			checkSupport.tools.has(tool),
		);
		if (!ledger || check.sourceInfo.path !== `<inline:${ledger.name}>`)
			registered.delete("task_check");
	}
	const coordinator = tools.find((tool) => tool.name === "task_todo");
	if (coordinator) {
		const ledger = factory.plan.tools.find((tool) =>
			coordinatorSupport.tools.has(tool),
		);
		if (ledger && coordinator.sourceInfo.path !== `<inline:${ledger.name}>`)
			registered.delete("task_todo");
	}
	// The speaker's tier limits the tools.
	const { tier } = request.speaker;
	// An approving turn also has the held calls' tools, which a dispatched worker may have used.
	// The agent server may keep a speaker below the owner tier out of memory: no tools, no block.
	const withheld =
		request.agent !== undefined &&
		options.agents?.memory === "owners" &&
		tier !== "owner";
	// Single-item dispatches must not inherit the implicit attachment, image
	// or approval tools that an ordinary session adds to the requested tools.
	const only = isCheckChannel(request.channel) ? "task_check" : "todo";
	const wanted = isolated
		? request.provenance === "handoff" &&
			tier === "owner" &&
			request.selection.tools.includes(only)
			? [only]
			: []
		: turnTools(
				{
					selected: factory.toolsFor(
						request.selection,
						channelSession.runner !== undefined,
						channelSession.hasWorkspace,
					),
					held: request.confirmed && pending ? pending.calls : [],
					tier,
					withheld,
				},
				tiers,
			);
	const markPrivateMemory = recordMemoryTurn(
		session.sessionManager,
		request.speaker.principalId,
		!withheld &&
			channelSession.memory !== "none" &&
			memoryReader(conversation, request.speaker) !== undefined &&
			loadsMemory(registered),
	);
	return {
		pending,
		tier,
		withheld,
		markPrivateMemory,
		yoloEnabled: yolo?.enabled,
		// Activate only after the running turn and its memory marker are visible to tools.
		activate(who: OwnerIdentity) {
			const missing = wanted.filter((name) => !registered.has(name));
			if (missing.length > 0) {
				options.logger.warn(
					{
						channel: request.channel,
						selection: request.selection.id,
						missing,
					},
					"selected tools missing; running without them",
				);
			}
			channelSession.tools = wanted.filter((name) => registered.has(name));
			session.setActiveToolsByName([...channelSession.tools]);
			gate.beginTurn(
				request.selection.id,
				request.agent?.task && request.provenance === "handoff"
					? "task-handoff"
					: request.confirmed === true,
				who,
				request.speaker,
				conversation.visibility === "private",
				yolo?.approve,
				request.byMessage === true,
				pending?.calls ?? [],
			);
			if (request.confirmed && pending && pending.calls.length > 0) {
				options.logger.info(
					{
						channel: request.channel,
						tools: pending.calls.map((call) => call.tool),
					},
					"confirmed actions released",
				);
			}
		},
	};
}
