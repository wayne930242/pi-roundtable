import type { TransactionSQL } from "bun";
import type { RoutingTable } from "../agents/routes.ts";
import type { AgentRuntime } from "../contract/runtime.ts";
import type {
	ChannelKey,
	PendingConfirmation,
} from "../domain/conversation.ts";
import type { IdentityRef } from "../identity/principal-store.ts";
import type { AgentWorkspace, AvatarStudio } from "./agent-assets.ts";
import type { AgentDirectory } from "./agent-directory.ts";
import type { ManagedCall } from "./managed-approvals.ts";
import type { AgentTeam } from "./services.ts";

/** What the agent server builds, for the plugins set up after it. */
export interface AgentServer {
	team: AgentTeam;
	/** Read-only lookups of agents and groups; edits go through the team. */
	directory: AgentDirectory;
	/**
	 * The named archived definitions unique to this team, or undefined if the authenticated
	 * identity no longer holds this owner account. A session check shares the read-only
	 * snapshot. Recheck before delivery; no method means no archive access.
	 * `createdAt` is UTC with microseconds; `generation` identifies that birth, not a restore.
	 */
	archiveSources?(input: {
		ownerId: string;
		identity: IdentityRef;
		names: readonly string[];
		/** Share the read-only workSources session snapshot when resolving a mixed origin. */
		snapshot?: TransactionSQL;
		checkSession?: ((tx: TransactionSQL) => Promise<boolean>) | undefined;
	}): Promise<
		| {
				teamId: string;
				agents: {
					name: string;
					parent: string | null;
					/** Explicit source channel, not the creator's room. Absent on older hosts. */
					origin?: string | null;
					createdAt: string;
					generation: string;
				}[];
		  }
		| undefined
	>;
	/** Active room definitions unique to this team, in a live owner/session snapshot.
	 * `null` identity is for an already authenticated actorless owner, never archive access.
	 * Birth has the same precision and meaning as in archiveSources. */
	workSources?(input: {
		ownerId: string;
		identity: IdentityRef | null;
		agents: readonly string[];
		groups: readonly string[];
		checkSession?: ((tx: TransactionSQL) => Promise<boolean>) | undefined;
		/** For one active room and a linked owner only. Store the surface message under the
		 * same grant and definition locks. Throw on a stale generation to roll it back. */
		record?(
			tx: TransactionSQL,
			snapshot: NonNullable<
				Awaited<ReturnType<NonNullable<AgentServer["workSources"]>>>
			>,
		): Promise<void>;
	}): Promise<
		| {
				teamId: string;
				rooms: {
					kind: "agent" | "group";
					name: string;
					displayName: string;
					parent: string | null;
					origin: string | null;
					createdAt: string;
					generation: string;
				}[];
		  }
		| undefined
	>;
	/** Pin the owner and the exact definition from a work or archive grant.
	 * A surface with its own thread definitions locks those itself (pass null).
	 * This does not replace checking access to the source on the surface. */
	lockWorkSource?(
		tx: TransactionSQL,
		source: {
			ownerId: string;
			identity: IdentityRef | null;
			definition: {
				kind: "agent" | "group";
				name: string;
				createdAt: string;
				status: "active" | "archived";
			} | null;
		},
	): Promise<boolean>;
	/** Pin the active room and any seat on this transaction, including the team's
	 * real session key and tool selection. Not a viewer or speaker grant. */
	approvalSeat?(
		tx: TransactionSQL,
		call: ManagedCall,
	): Promise<
		| {
				generation: string;
				/** Stable room birth for lockWorkSource after a seat or presentation edit. */
				roomCreatedAt: string;
				current(): boolean;
		  }
		| undefined
	>;
	/** What one ended stretch of an agent's or group's room left outside the surface's own log:
	 * its conversations with the model, their files and settled approvals. The surface proves the
	 * caller's access and the stretch. Absent when the runtime cannot remove just that. */
	endedRooms?: {
		/** Whether an approval asked for in the stretch still waits or runs. */
		waits(
			tx: TransactionSQL,
			room: ChannelKey,
			stretch: Parameters<NonNullable<AgentRuntime["discardEnded"]>>[1],
		): Promise<boolean>;
		/** Delete its rows, on the transaction that deletes the surface's own. */
		erase(
			tx: TransactionSQL,
			room: ChannelKey,
			stretch: Parameters<NonNullable<AgentRuntime["discardEnded"]>>[1],
		): Promise<void>;
		/** Remove its files, after that transaction. Safe to repeat. */
		discard(
			room: ChannelKey,
			stretch: Parameters<NonNullable<AgentRuntime["discardEnded"]>>[1],
		): Promise<void>;
	};
	/** The runtime every agent-server turn runs on: the same one `RUNTIME` provides. */
	runtime: AgentRuntime;
	/** Decides whether the owner's reply approves the actions the assistant held for them. */
	approvals: {
		approves(pending: PendingConfirmation, reply: string): Promise<boolean>;
	};
	/** Agents' pictures. */
	avatars: AvatarStudio;
	/** Where the agents' files are: the directories their shell and file tools run in. */
	workspace: AgentWorkspace;
	routes?: RoutingTable; // where work no person started lands; the built-in server sets it
}
