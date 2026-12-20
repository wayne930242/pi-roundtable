import type { PromptFrame, PromptOutcome } from "./prompt-types.ts";

/** Offer alongside the normal app protocol. The server still speaks app v1. */
export const APPROVAL_PROTOCOL = "roundtable.approvals.v1";
/** The page pins encodeURIComponent(session.principal.id), never an actor to act as. */
export const APPROVAL_PRINCIPAL = "x-approval-principal";

interface Key {
	ref: string;
	generation: string;
}
export interface ApprovalDecision {
	generation: string;
	requestId: string;
	choice: "approve" | "decline";
	/** Required for live cards only. */
	revision?: 1;
}
export interface ApprovalStop {
	generation: string;
	requestId: string;
	target: string;
}
export type ApprovalOrigin =
	| {
			kind: "web";
			room: string;
			seat: string;
			turnId: string;
			scheduled?: true;
	  }
	| { kind: "personal"; turnId: string; scheduled: true }
	| {
			kind: "task";
			team: string;
			owner: string;
			taskId: string;
			conversationId: string;
			assignmentVersion: number;
			agent: string;
			turnId: string;
			standing?: { slot: number; due: string };
	  };

type Frame = Extract<PromptFrame, { kind: "approval" }>;
export interface ManagedApprovalView extends Key {
	kind: "managed";
	origin: ApprovalOrigin;
	at: string;
	expiresAt: string;
	presenter: string;
	requester: string;
	message: string;
	copy?: { label?: string; text: string };
	/** Original Web slot only. An operation can be actionable without one. */
	prompt?: string;
	frame?: Frame;
	phase:
		| "open"
		| "queued"
		| "declined"
		| "cancelled"
		| "stopped"
		| "stopping"
		| "dispatched"
		| "withdrawn"
		| "expired"
		| "stale"
		| "succeeded"
		| "failed"
		| "unknown";
	decision?: { choice: "approve" | "decline"; at: string };
	stoppedAt?: string;
	target?: string;
}
export interface LiveApprovalView extends Key {
	kind: "live";
	revision: 1;
	room: string;
	at: string;
	expiresAt: string;
	source: string;
	requester: string;
	frame: Frame;
}
export interface LiveApprovalReceipt extends Key {
	kind: "live";
	revision: 2;
	outcome: Exclude<PromptOutcome, "answered">;
	closedAt: string;
	by?: string;
}
export interface StopReceipt extends Key {
	phase: ManagedApprovalView["phase"];
	stoppedAt: string;
}
export interface NativeApproval {
	prompt: string;
	kind: "ordinary" | "live" | "managed";
	/** One audience for both buttons, never a grant to press. */
	canDecide: boolean;
}
export interface ApprovalSnapshot {
	cards: (ManagedApprovalView | LiveApprovalView)[];
	native: NativeApproval[];
}
export type ApprovalDetail =
	| ManagedApprovalView
	| LiveApprovalView
	| LiveApprovalReceipt;
