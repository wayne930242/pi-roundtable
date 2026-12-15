import { PgAgentStore } from "../agents/agent-store.ts";
import { type ServiceKey, serviceKey } from "../contract/services.ts";
import type { TaskLedger } from "../modules/task-ledger/ledger.ts";
import {
	ledgerMigration,
	statusMigration,
} from "../modules/task-ledger/schema.ts";
import { ledgerService } from "../modules/task-ledger/service.ts";
import type { RoundtablePlugin } from "../plugin-api/plugin.ts";
import { AGENTS, IDENTITY } from "../plugin-api/services.ts";

export const TASK_LEDGER: ServiceKey<TaskLedger> = serviceKey<TaskLedger>(
	"roundtable.task-ledger",
);

/** Opt in before registering the plugins that read the ledger. No tools or turns are installed. */
export function taskLedger(): RoundtablePlugin {
	return {
		name: "task-ledger",
		migrations: [ledgerMigration, statusMigration],
		requires: [AGENTS, IDENTITY],
		provides: [TASK_LEDGER],
		setup(context) {
			const { services } = context;
			const server = services.get(AGENTS);
			const { ledger, availability } = ledgerService(context.database(), {
				identity: services.get(IDENTITY),
				server,
			});
			if (server.directory instanceof PgAgentStore)
				server.directory.projectAvailability = availability;
			services.provide(TASK_LEDGER, ledger);
			return {};
		},
	};
}
