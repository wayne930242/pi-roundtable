import { readCharacter } from "../../characters/index.ts";
import { scopeToGuild } from "../db/guild-scope.ts";
import { convergeLegacyChannelPlaces } from "../db/legacy-channels.ts";
import type { Migration } from "../db/migrations.ts";
import type { ThinkingLevel } from "../domain/models.ts";
import { promptHistoryMigration } from "../modules/prompts/prompt-history.ts";
import { AgentConversations } from "./agent-conversations.ts";
import { outboxMigration } from "./agent-outbox.ts";
import type { Agent, AgentGroup, AgentStatus } from "./agent-rules.ts";
import { HelperPresets } from "./helper-presets.ts";

export interface AgentRow {
	name: string;
	created_at: Date;
	display_name: string;
	prompt: string;
	avatar_prompt: string;
	avatar_hash: string | null;
	/** jsonb: the stored spec, an object, or null before the team dressed the agent. */
	character: unknown | null;
	channel_id: string | null;
	model: string | null;
	thinking: ThinkingLevel | null;
	status: AgentStatus;
	parent: string | null;
	finished_at: Date | null;
	origin: string | null;
	preset: string | null;
}

export interface GroupRow {
	name: string;
	display_name: string;
	channel_id: string | null;
	members: string;
	host: string;
	status: AgentStatus;
}

export const toAgent = (row: AgentRow): Agent => {
	const character = readCharacter(row.character);
	return {
		name: row.name,
		createdAt: row.created_at,
		displayName: row.display_name,
		prompt: row.prompt,
		avatarPrompt: row.avatar_prompt,
		...(character ? { character } : {}),
		...(row.avatar_hash ? { avatarHash: row.avatar_hash } : {}),
		...(row.channel_id ? { channelId: row.channel_id } : {}),
		...(row.model ? { model: row.model } : {}),
		...(row.thinking ? { thinking: row.thinking } : {}),
		status: row.status,
		...(row.parent ? { parent: row.parent } : {}),
		...(row.finished_at ? { finishedAt: row.finished_at } : {}),
		...(row.origin ? { origin: row.origin } : {}),
		...(row.preset ? { preset: row.preset } : {}),
	};
};

export const toGroup = (row: GroupRow): AgentGroup => ({
	name: row.name,
	displayName: row.display_name,
	...(row.channel_id ? { channelId: row.channel_id } : {}),
	members: row.members.split(",").filter(Boolean),
	host: row.host,
	status: row.status,
});

/** The store's tables; the host runs this before any store attaches. */
export const agentsMigration: Migration = {
	name: "agents",
	up: async (sql) => {
		await sql`
			CREATE TABLE IF NOT EXISTS agents (
				name text PRIMARY KEY,
				display_name text NOT NULL,
				prompt text NOT NULL,
				avatar_prompt text NOT NULL,
				avatar_hash text,
				channel_id text UNIQUE,
				status text NOT NULL DEFAULT 'active',
				created_at timestamptz NOT NULL DEFAULT now(),
				updated_at timestamptz NOT NULL DEFAULT now()
			)`;
		await sql`ALTER TABLE agents ADD COLUMN IF NOT EXISTS model text`;
		await sql`ALTER TABLE agents ADD COLUMN IF NOT EXISTS thinking text`;
		await sql`
			CREATE TABLE IF NOT EXISTS agent_groups (
				name text PRIMARY KEY,
				display_name text NOT NULL,
				channel_id text NOT NULL UNIQUE,
				-- Comma-separated agent names, which never contain a comma.
				members text NOT NULL,
				host text NOT NULL,
				status text NOT NULL DEFAULT 'active',
				created_at timestamptz NOT NULL DEFAULT now()
			)`;
		await sql`
			CREATE TABLE IF NOT EXISTS agent_group_messages (
				id bigserial PRIMARY KEY,
				group_name text NOT NULL,
				author text NOT NULL,
				author_name text NOT NULL,
				text text NOT NULL,
				created_at timestamptz NOT NULL DEFAULT now()
			)`;
		await sql`CREATE INDEX IF NOT EXISTS agent_group_messages_group ON agent_group_messages (group_name, id)`;
		await sql`
			CREATE TABLE IF NOT EXISTS agent_group_cursors (
				group_name text NOT NULL,
				agent_name text NOT NULL,
				last_id bigint NOT NULL,
				PRIMARY KEY (group_name, agent_name)
			)`;
	},
};

/** The table of stored places: one row per agent or group per surface, under the team's id. */
export const agentPlacesMigration: Migration = {
	name: "agent-places",
	up: async (sql) => {
		await sql`
			CREATE TABLE IF NOT EXISTS agent_places (
				team_id text NOT NULL,
				kind text NOT NULL CHECK (kind IN ('agent', 'group')),
				name text NOT NULL,
				surface text NOT NULL,
				external_id text NOT NULL,
				created_at timestamptz NOT NULL DEFAULT now(),
				PRIMARY KEY (team_id, kind, name, surface),
				UNIQUE (team_id, surface, external_id)
			)`;
	},
};

/**
 * The migrations of the store's tables for the guild the process serves, or the local team
 * without Discord: the tables, then each row's guild, with existing rows given `teamId`, then
 * the group channel made optional.
 */
export function agentMigrations(teamId: string): Migration[] {
	return [
		agentsMigration,
		{
			name: "agents-guild",
			up: (sql) =>
				scopeToGuild(sql, teamId, [
					{ table: "agents", key: ["name"] },
					{ table: "agent_groups", key: ["name"] },
					{ table: "agent_group_messages", key: ["id"] },
					{ table: "agent_group_cursors", key: ["group_name", "agent_name"] },
				]),
		},
		// A team without Discord has groups that live in rooms only, with no channel.
		{
			name: "agent-groups-channel-optional",
			up: async (sql) => {
				await sql`ALTER TABLE agent_groups ALTER COLUMN channel_id DROP NOT NULL`;
			},
		},
		// The composed look, dressed in code at the team's start; rows keep their drawn picture until then.
		{
			name: "agents-character",
			up: async (sql) => {
				await sql`ALTER TABLE agents ADD COLUMN IF NOT EXISTS character jsonb`;
			},
		},
		// Temp knights: who made an agent, and when a temp knight last went quiet. Both are null for a permanent knight.
		{
			name: "agents-helpers",
			up: async (sql) => {
				await sql`ALTER TABLE agents ADD COLUMN IF NOT EXISTS parent text`;
				await sql`ALTER TABLE agents ADD COLUMN IF NOT EXISTS finished_at timestamptz`;
				await sql`CREATE INDEX IF NOT EXISTS agents_parent ON agents (guild_id, parent)`;
			},
		},
		// The conversation a temp knight was made from, which alone may message it.
		{
			name: "agents-helper-origin",
			up: async (sql) => {
				await sql`ALTER TABLE agents ADD COLUMN IF NOT EXISTS origin text`;
			},
		},
		// The change history of the agents' prompts; the prompts plugin creates the same table for its documents.
		promptHistoryMigration("agent-prompt-history"),
		// Agent messages the host refused while it stopped, replayed at the next start.
		outboxMigration(),
		// Where each agent last ran a turn, so a message to it finds that conversation after a restart.
		AgentConversations.migration,
		// The temp-knight presets each agent saved; kept when the agent is archived.
		HelperPresets.migration,
		// The preset a temp knight was made from, by name.
		{
			name: "agents-helper-preset",
			up: async (sql) => {
				await sql`ALTER TABLE agents ADD COLUMN IF NOT EXISTS preset text`;
			},
		},
		// Whom a preset is shared with, besides the agent that saved it.
		HelperPresets.sharingMigration,
		// The places of agents and groups on the surfaces that make or bind their own; stored places only.
		agentPlacesMigration,
	];
}

/**
 * Until 1.0 the channel columns stay the source a rollback reads: the table follows them at every
 * boot, for this team's rows. Declared after `moveTeam`, which moves the rows of a former id in
 * with their channel ids, so the rows it moved get their places at that same boot.
 */
export function agentPlacesConvergence(teamId: string): Migration {
	return {
		name: "agent-places-from-channels",
		runs: "every-boot",
		up: convergeLegacyChannelPlaces(teamId),
	};
}
