import type { TransactionSQL } from "bun";
import { type Speaker, SYSTEM_PRINCIPAL } from "pi-roundtable";
import type { OwnerAppOptions } from "../../app/app-options.ts";
import { teamOf } from "../../pocket/access.ts";
import { type SpaceAccess, spacesOf } from "../access.ts";
import { isGuest } from "../guests/store.ts";
import { PlanError, type Scope } from "./plan.ts";

/** Only the Builder's own operations. No login, task book or access to others' Spaces. */
export type OwnerWay = Pick<
	SpaceAccess,
	"scope" | "team" | "me" | "open" | "lock" | "check" | "veto" | "close"
> & { recheck(): Promise<void> };

interface Dispatch {
	speaker: Speaker;
	via: "room" | "task";
	provenance?: "handoff";
}
export interface KnightAsk extends Dispatch {
	id: string;
	knight: { name: string; displayName: string };
	task: string;
	on?: string;
}
export interface Grant {
	via: Dispatch["via"];
	/** A deleted knight's name can be used again. */
	generation: string;
}
export function admitsKnight({ speaker, via, provenance }: Dispatch): boolean {
	return (
		speaker.tier === "owner" &&
		!!speaker.principalId &&
		speaker.principalId !== SYSTEM_PRINCIPAL &&
		!isGuest(speaker.principalId) &&
		(via === "task" || (via === "room" && !provenance))
	);
}

/** Pin the same facts the task ledger pins, including a knight's full birth timestamp.
 * Neither a cached tier nor an active directory entry suffices across host processes. */
export function knightWay(
	app: OwnerAppOptions,
	scope: Scope,
	knight: string,
	generation?: string,
) {
	const { team, owner } = scope;
	const active = () => {
		const agent = app.agents.directory.agent(knight);
		return agent?.status === "active" && agent.parent === undefined;
	};
	const check = async (tx: TransactionSQL) => {
		if (!active()) throw new PlanError("knight_off");
		const [row]: { born: string }[] =
			await tx`SELECT extract(epoch FROM created_at)::text AS born FROM agents
			WHERE guild_id=${team} AND name=${knight} AND status='active' AND parent IS NULL FOR SHARE`;
		if (!row || (generation !== undefined && row.born !== generation))
			throw new PlanError("knight_off");
		if (
			teamOf(app) !== team ||
			owner === SYSTEM_PRINCIPAL ||
			!(await app.taskLedger?.entryHooks?.canManage(tx, owner))
		)
			throw new PlanError("signed_out");
		generation = row.born;
	};
	return {
		...spacesOf(team, owner),
		scope,
		check,
		async recheck() {
			await app.database.begin(check);
		},
		grant(via: Grant["via"]): Grant {
			if (!generation) throw new PlanError("knight_off");
			return { via, generation };
		},
		veto: () => !active() || teamOf(app) !== team,
		close() {},
	};
}
