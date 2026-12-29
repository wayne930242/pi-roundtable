import type { PgAgentStore } from "../agents/agent-store.ts";
import { type ServiceKey, serviceKey } from "../contract/services.ts";
import type { LedgerHost } from "../modules/task-ledger/access.ts";
import { approvalOriginsMigration } from "../modules/task-ledger/approval-origins.ts";
import {
	registerTaskApprovals,
	type TaskApprovalPolicy,
} from "../modules/task-ledger/approval-source.ts";
import { approvalStatus } from "../modules/task-ledger/approval-status.ts";
import { archiveHeartbeat } from "../modules/task-ledger/heartbeat.ts";
import { historyMigration } from "../modules/task-ledger/history-schema.ts";
import {
	inboxDispatchedMigration,
	inboxMigration,
	legacyDispatchMigration,
} from "../modules/task-ledger/inbox-schema.ts";
import type { TaskLedger } from "../modules/task-ledger/ledger-port.ts";
import {
	campaignAdmissionMigration,
	campaignClosingsMigration,
	campaignNumbersMigration,
	campaignProgressMigration,
	draftAdmissionMigration,
	failuresMigration,
	ledgerMigration,
	requestsMigration,
	runnersMigration,
	statusMigration,
	workDraftsMigration,
} from "../modules/task-ledger/schema.ts";
import { ledgerService } from "../modules/task-ledger/service.ts";
import { entryCreator } from "../modules/task-ledger/session-access.ts";
import { ledgerTools } from "../modules/task-ledger/session-tools.ts";
import { standingReviewTool } from "../modules/task-ledger/standing-review-tool.ts";
import {
	standingRequestsMigration,
	standingReviewDraftMigration,
	standingReviewsMigration,
	standingTransferMigration,
} from "../modules/task-ledger/standing-schema.ts";
import { standingDispatchMigration } from "../modules/task-ledger/standing-timing.ts";
import { taskChecksMigration } from "../modules/task-ledger/task-check-schema.ts";
import { CHECK_TOOL } from "../modules/task-ledger/task-check-tool.ts";
import { purgeMigration } from "../modules/task-ledger/task-purge.ts";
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
	reviewNewTasks = false,
	approvals,
}: {
	autoArchive?: boolean;
	/** Opt in only the registered tools and authenticated task surfaces. */
	approvals?: TaskApprovalPolicy;
	/** Track actual dispatches on newly prepared links. Never backfill old conversations. */
	campaigns?: boolean;
	/** Have the coordinator look over each task an owner makes, and start none before the owner confirmed it. */
	reviewNewTasks?: boolean;
} = {}): RoundtablePlugin {
	let register: (() => void) | undefined;
	return {
		name: "task-ledger",
		preflight: () => register?.(),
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
			approvalOriginsMigration,
			inboxMigration,
			legacyDispatchMigration,
			inboxDispatchedMigration,
			failuresMigration,
			purgeMigration,
			taskChecksMigration,
		],
		requires: autoArchive ? [AGENTS, IDENTITY, SCHEDULES] : [AGENTS, IDENTITY],
		provides: [TASK_LEDGER],
		setup(context) {
			const { services } = context;
			const server = services.get(AGENTS);
			const host: LedgerHost = {
				identity: services.get(IDENTITY),
				server,
				campaigns,
				purging: { queue: context.queue, logger: context.logger },
				reviewNewTasks,
			};
			const sql = context.database();
			const {
				ledger,
				publish,
				forCampaignTurn,
				coordinatorTodo,
				itemChannel,
				availability,
				inbox,
				checks,
				checkTool,
				background,
				recover,
				purges,
				sweep,
			} = ledgerService(sql, host);
			if (approvals)
				register = () => registerTaskApprovals(sql, host, ledger, approvals);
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
				entryCreator(sql, host),
			);
			tools.sessionTools.push(checkTool);
			tools.toolTiers[CHECK_TOOL] = "owner";
			const recovery = { name: "task-recovery", start: recover };
			const monitors = approvals
				? [recovery, approvalStatus(sql, host, publish, context.logger)]
				: [recovery];
			const { claim, service } = background(context.queue);
			monitors.push(
				inbox(context.logger),
				checks(context.logger),
				service,
				purges,
			);
			const channels = [claim];
			if (!autoArchive) return { ...tools, channels, services: monitors };
			return {
				...tools,
				channels,
				services: [
					...monitors,
					archiveHeartbeat(
						() => sweep(services.get(SCHEDULES), context.queue),
						context.logger,
					),
				],
			};
		},
	};
}
