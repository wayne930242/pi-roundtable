import { isDeepStrictEqual } from "node:util";
import type { QueuePort } from "../contract/channels.ts";
import { AgentError } from "../domain/errors.ts";
import type { AgentTurnScope, TurnSelection } from "../domain/sessions.ts";
import {
	type TaskAdmission,
	taskTurnGuard,
} from "../domain/task-turn-guard.ts";
import type { ManagedCall } from "../plugin-api/managed-approvals.ts";
import type {
	OpenTaskConversation,
	TaskSessionResolver,
} from "../plugin-api/task-conversation.ts";
import type { TaskInvocations } from "./task-invocations.ts";
import { forTaskToolTurn } from "./task-tool-scope.ts";

interface TaskQueue {
	selected(call: ManagedCall): boolean;
	enqueue(
		call: ManagedCall,
		manager: TaskSessionResolver,
		id: string,
		admission: TaskAdmission,
		run: () => Promise<void>,
	): Promise<void>;
}

// The plugin and host can load separate copies. Do not publish an approval
// dispatch method on a conversation or a transferable grant on the ledger.
const key = Symbol.for("pi-roundtable.task-decision-queues.v1");
const realm: typeof globalThis & {
	[key]?: WeakMap<OpenTaskConversation, TaskQueue>;
} = globalThis;
const queues = realm[key] ?? new WeakMap<OpenTaskConversation, TaskQueue>();
if (!realm[key]) Object.defineProperty(realm, key, { value: queues });

export function taskApprovalQueue(open?: OpenTaskConversation) {
	return open?.withSubmission && queues.get(open);
}

export function bindTaskApprovals(
	open: OpenTaskConversation,
	invocations: TaskInvocations,
	queue: QueuePort,
	selection: (scope: AgentTurnScope) => TurnSelection,
) {
	queues.set(open, {
		selected(call) {
			const scope = call.agent;
			return (
				!!scope?.task &&
				isDeepStrictEqual(
					call.selection,
					forTaskToolTurn(
						selection(scope),
						scope,
						call.channel,
						call,
						!call.provenance,
					),
				)
			);
		},
		async enqueue(call, manager, id, admission, run) {
			const task = call.agent?.task;
			const guard = taskTurnGuard(manager);
			if (!task || !guard || !admission.decision)
				throw new AgentError("Task approval unavailable.");
			const conversation = await open(
				call.speaker,
				manager,
				task.conversationId,
			);
			if (admission.veto() !== false || conversation.channel !== call.session)
				return;
			await invocations.decision(
				queue,
				{
					...task,
					guard,
					channel: call.session,
					principal: call.speaker.principalId,
				},
				id,
				admission,
				conversation,
				run,
			);
		},
	});
}
