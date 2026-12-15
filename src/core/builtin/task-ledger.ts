import { Type } from "typebox";
import { type ServiceKey, serviceKey } from "../contract/services.ts";
import type { SessionTool } from "../domain/sessions.ts";
import { TASK_TOOL_GROUP } from "../domain/task-channel.ts";
import { archiveHeartbeat } from "../modules/task-ledger/heartbeat.ts";
import { historyMigration } from "../modules/task-ledger/history-schema.ts";
import {
	type TaskLedger,
	TaskLedgerError,
} from "../modules/task-ledger/ledger.ts";
import {
	ledgerMigration,
	statusMigration,
} from "../modules/task-ledger/schema.ts";
import { ledgerService } from "../modules/task-ledger/service.ts";
import { defineTool, ToolRefusal } from "../plugin-api/define.ts";
import type { RoundtablePlugin } from "../plugin-api/plugin.ts";
import { AGENTS, IDENTITY, SCHEDULES } from "../plugin-api/services.ts";

export const TASK_LEDGER: ServiceKey<TaskLedger> = serviceKey<TaskLedger>(
	"roundtable.task-ledger",
);

function followUp(ledger: TaskLedger): SessionTool {
	const tool = defineTool({
		name: "task_defer",
		minTier: "owner",
		description:
			"File a separate follow-up for later. Returns its ID; it stays unassigned and no work starts.",
		parameters: Type.Object(
			{
				title: Type.String({ minLength: 1 }),
				description: Type.Optional(Type.String()),
			},
			{ additionalProperties: false },
		),
		async run(input, turn) {
			try {
				return await ledger.forTurn(turn).defer(input);
			} catch (error) {
				if (!(error instanceof TaskLedgerError)) throw error;
				throw new ToolRefusal(
					error.code === "invalid"
						? "Give the follow-up a title."
						: "This assignment is no longer available.",
				);
			}
		},
	});
	// Conditional tools must not be required by preflight's ordinary sessions.
	const { factory, revision } = tool.session.snapshot();
	return {
		...tool.session,
		snapshot: () => ({
			revision,
			groups: [{ name: TASK_TOOL_GROUP, tools: [tool.name] }],
			factory: (session) =>
				session.agent?.task && !session.agent.group ? factory(session) : null,
		}),
	};
}

/** Opt in before registering the plugins that read the ledger. Only task conversations can file follow-ups. */
export function taskLedger({
	autoArchive = false,
}: {
	autoArchive?: boolean;
} = {}): RoundtablePlugin {
	return {
		name: "task-ledger",
		migrations: [ledgerMigration, statusMigration, historyMigration],
		requires: autoArchive ? [AGENTS, IDENTITY, SCHEDULES] : [AGENTS, IDENTITY],
		provides: [TASK_LEDGER],
		setup(context) {
			const { services } = context;
			const { ledger, sweep } = ledgerService(context.database(), {
				identity: services.get(IDENTITY),
				server: services.get(AGENTS),
			});
			services.provide(TASK_LEDGER, ledger);
			return {
				services: autoArchive
					? [
							archiveHeartbeat(
								() => sweep(services.get(SCHEDULES), context.queue),
								context.logger,
							),
						]
					: [],
				sessionTools: [followUp(ledger)],
				toolTiers: { task_defer: "owner" },
			};
		},
	};
}
