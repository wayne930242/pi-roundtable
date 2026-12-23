/** What the main entry publishes of plugins' tools, how they are held and how a host manages that. */
export { isPrivateTool } from "../domain/private-tools.ts";
export {
	definePlugin,
	defineTool,
	type PrivateToolSpec,
	type PrivateToolTurn,
	type ToolContribution,
	type ToolOutput,
	ToolRefusal,
	type ToolSpec,
	type ToolTurn,
} from "./define.ts";
export type {
	ClassedHold,
	HoldCheck,
	HoldContext,
	HoldDescription,
	HoldRule,
} from "./holds.ts";
export type {
	ManagedAccess,
	ManagedAdmission,
	ManagedApprovals,
	ManagedBinding,
	ManagedCall,
	ManagedCard,
	ManagedCheck,
	ManagedGrace,
	ManagedOccasion,
	ManagedOrigin,
	ManagedRef,
	ManagedSource,
	ManagedTool,
} from "./managed-approvals.ts";
