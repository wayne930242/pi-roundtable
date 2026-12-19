import type { PgAgentStore } from "../agents/agent-store.ts";
import { type ServiceKey, serviceKey } from "../contract/services.ts";
import { archiveHeartbeat } from "../modules/task-ledger/heartbeat.ts";
import { historyMigration } from "../modules/task-ledger/history-schema.ts";
import type { TaskLedger } from "../modules/task-ledger/ledger.ts";
import {
	campaignAdmissionMigration,
	campaignClosingsMigration,
	campaignNumbersMigration,
	campaignProgressMigration,
	draftAdmissionMigration,
	ledgerMigration,
	requestsMigration,
	runnersMigration,
	statusMigration,
	workDraftsMigration,
} from "../modules/task-ledger/schema.ts";
import { ledgerService } from "../modules/task-ledger/service.ts";
import { ledgerTools } from "../modules/task-ledger/session-tools.ts";
import { standingReviewTool } from "../modules/task-ledger/standing-review-tool.ts";
import {
	standingRequestsMigration,
	standingReviewDraftMigration,
	standingReviewsMigration,
	standingTransferMigration,
} from "../modules/task-ledger/standing-schema.ts";
import { standingDispatchMigration } from "../modules/task-ledger/standing-timing.ts";
import {
	campaignTodosMigration,
	todoAssignmentsMigration,
	todoCompletionsMigration,
} from "../modules/task-ledger/todo-schema.ts";
import type { RoundtablePlugin } from "../plugin-api/plugin.ts";
import { AGENTS, IDENTITY, SCHEDULES } from "../plugin-api/services.ts";

export const TASK_LEDGER: ServiceKey<TaskLedger> = serviceKey<TaskLedger>(
	"roundtable.task-ledger",
);

/** Opt in before registering the plugins that read the ledger. */
export function taskLedger({
	autoArchive = false,
	campaigns = false,
}: {
	autoArchive?: boolean;
	/** Track actual dispatches on newly prepared links. Never backfill old conversations. */
	campaigns?: boolean;
} = {}): RoundtablePlugin {
	return {
		name: "task-ledger",
		migrations: [
			ledgerMigration,
			statusMigration,
			historyMigration,
			requestsMigration,
			runnersMigration,
			workDraftsMigration,
			draftAdmissionMigration,
			campaignAdmissionMigration,
			campaignClosingsMigration,
			campaignTodosMigration,
			standingRequestsMigration,
			standingTransferMigration,
			standingDispatchMigration,
			campaignNumbersMigration,
			todoCompletionsMigration,
			todoAssignmentsMigration,
			standingReviewsMigration,
			standingReviewDraftMigration,
			campaignProgressMigration,
		],
		requires: autoArchive ? [AGENTS, IDENTITY, SCHEDULES] : [AGENTS, IDENTITY],
		provides: [TASK_LEDGER],
		setup(context) {
			const { services } = context;
			const server = services.get(AGENTS);
			const host = { identity: services.get(IDENTITY), server, campaigns };
			const sql = context.database();
			const {
				ledger,
				forCampaignTurn,
				coordinatorTodo,
				itemChannel,
				availability,
				recover,
				sweep,
			} = ledgerService(sql, host);
			// The CLI and a project's plugins may load different copies of the package.
			const directory: typeof server.directory &
				Partial<Pick<PgAgentStore, "projectAvailabilityWith">> =
				server.directory;
			directory.projectAvailabilityWith?.(availability);
			services.provide(TASK_LEDGER, ledger);
			const tools = ledgerTools(
				ledger,
				server,
				forCampaignTurn,
				itemChannel,
				campaigns ? standingReviewTool(sql, host) : undefined,
				coordinatorTodo,
			);
			const recovery = { name: "task-recovery", start: recover };
			if (!autoArchive) return { ...tools, services: [recovery] };
			return {
				...tools,
				services: [
					recovery,
					archiveHeartbeat(
						() => sweep(services.get(SCHEDULES), context.queue),
						context.logger,
					),
				],
			};
		},
	};
}
