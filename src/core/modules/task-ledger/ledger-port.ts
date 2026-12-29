import type { TransactionSQL } from "bun";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type {
	ManagedAdmission,
	ManagedCard,
	ManagedRef,
} from "../../plugin-api/managed-approvals.ts";
import type { TaskLocation } from "./approval-origins.ts";
import type { TaskLedgerView } from "./ledger.ts";
import type { OwnerPurgeView } from "./purge-port.ts";

export type { TaskChange } from "./ledger-tasks.ts";

export interface TaskLedger {
	/** The owner's current assignment in this task conversation. Recheck it under the task lock before use. */
	ownWork?(turn: Pick<ToolTurn, "speaker" | "channel" | "agent">): Promise<
		| {
				taskId: string;
				title: string;
				assignmentVersion: number;
				lock(tx: TransactionSQL): Promise<boolean>;
		  }
		| undefined
	>;
	/** A surface that creates tasks on behalf of an owner can rule them out, never grant an assignment. */
	excludeGeneratedWork?(
		generated: (
			tx: TransactionSQL,
			task: { team: string; owner: string; taskId: string },
		) => Promise<boolean>,
	): void;
	/** Re-read one exact card with its task locator. No search by agent or title. */
	approval?(
		admission: ManagedAdmission,
		key: ManagedRef,
	): Promise<(TaskLocation & { card: ManagedCard }) | undefined>;
	/** Pass the signed-in owner's server-resolved speaker, never a tool's speaker. When
	 * authenticated by a linked account, pin that identity through the final turn decision. */
	forOwner(speaker: Speaker & { identity?: IdentityRef }): TaskLedgerView &
		OwnerPurgeView & {
			webhooks?(guard: {
				taskId: string;
				checkSession(tx: TransactionSQL): Promise<boolean>;
				veto(): boolean;
			}): {
				list(): Promise<{
					webhooks: {
						id: string;
						name: string;
						once: boolean;
						created: string;
						createdBy: "owner";
						expiresAt: string | null;
						lastUsed: string | null;
					}[];
					unread: number;
				}>;
				create(input: {
					name: string;
					once?: boolean;
					expiresInMinutes?: number | null;
				}): Promise<{
					webhook: {
						id: string;
						name: string;
						once: boolean;
						created: string;
						createdBy: "owner";
						expiresAt: string | null;
						lastUsed: string | null;
					};
					token: string;
				}>;
				revoke(id: string): Promise<boolean>;
			};
		};
	/** A webhook token permits a deposit, never task reads or owner actions. */
	incoming?: (
		id: string,
		token: string,
	) => Promise<((payload: string) => Promise<boolean>) | undefined>;
	/** Trusted surface only: bind a fixed entry to the consenting owner and file an unassigned notification. */
	entryHooks?: {
		canManage: (
			tx: TransactionSQL,
			principal: string,
			identity?: IdentityRef,
		) => Promise<boolean>;
		authorize(
			agent: string,
			speaker: Speaker,
			login?: IdentityRef,
		): Promise<
			(
				tx: TransactionSQL,
			) => Promise<
				Parameters<NonNullable<TaskLedger["entryHooks"]>["receive"]>[0]
			>
		>;
		/** Keep the target with the credential. Resolve and file on the receipt transaction. */
		receive(
			target: {
				team: string;
				owner: string;
				agent: string;
				generation: string;
				grant: string;
				disableRevision: string | null;
			},
			agent: string,
		): Promise<
			| ((tx: TransactionSQL) => Promise<
					| {
							displayName: string;
							file(label: string, content: string): Promise<void>;
					  }
					| undefined
			  >)
			| undefined
		>;
	};
	/** Pass the actual host turn, not tool arguments. An agentless turn has no ledger access. */
	forTurn(
		turn: Pick<ToolTurn, "speaker" | "channel" | "agent">,
	): TaskLedgerView;
}
