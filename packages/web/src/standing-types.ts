import type { StandingRecurrence } from "pi-roundtable";

/** GET tasks/:taskId/standing/requests/:id. The origin is not a transfer choice. */
export type StandingRequestView = {
	id: string;
	taskId: string;
	createdAt: string;
	/** Present only after the coordinator submits a duplicate check and draft. */
	review?: {
		agent: string;
		taskVersion: number;
		duplicateCheck: string;
		document: string;
		assignee?: string;
		schedules?: readonly StandingRecurrence[];
	};
} & (
	| {
			agent: null;
			conversationId: string | null;
			reason: null;
			suggestedSchedule: null;
			futureWork: null;
	  }
	| {
			agent: string;
			conversationId: string;
			reason: string;
			suggestedSchedule: string;
			futureWork: string;
	  }
) &
	(
		| { status: "pending"; version: 1 | 2; decidedAt: null }
		| {
				status: "refused" | "cancelled" | "confirmed";
				version: 2 | 3;
				decidedAt: string;
		  }
	);

/** GET …/requests. Repeat query with cursor. POST a fresh request UUID to initiate. */
export type StandingRequestsView = { requests: StandingRequestView[] } & (
	| { more: true; cursor: string }
	| { more: false; cursor?: never }
);
export interface StandingRequestInput {
	requestId: string;
	conversationId?: string;
}

/** POST …/requests/:id/refuse or /cancel at the displayed request revision. */
export interface StandingDecisionInput {
	version: number;
}
/** POST …/requests/:id/confirm. Choose one campaign, or null only if none is open.
 * Use campaign-history and that campaign's paged todos to preview the transfer. */
export interface StandingConfirmInput extends StandingDecisionInput {
	taskVersion: number;
	source: string | null;
	document: string;
	assignee: string;
	schedules: readonly StandingRecurrence[];
}

/** GET tasks/:taskId/standing. Settings are immutable; only schedules are live.
 * POST …/standing/start with TaskDraftStartInput to repeat a started standing draft. */
export interface StandingView {
	settings: StandingConfirmInput & {
		assignmentVersion: number;
		id: string;
		taskId: string;
		timeZone: string;
	};
	schedules: {
		slot: number;
		recurrence: StandingRecurrence;
		timeZone: string;
		paused: boolean;
		nextRun: string | null;
		/** A one-off was dispatched, not necessarily completed. */
		campaignNumber?: number;
	}[];
	nextRun: string | null;
}
/** POST …/standing/schedules/:slot/pause or /remove. Use the confirmation id
 * and current task revision, not the pre-transfer revision in settings. */
export interface StandingScheduleInput {
	id: string;
	taskVersion: number;
}
export interface StandingScheduleReceipt {
	slot: number;
	action: "pause" | "remove";
}
