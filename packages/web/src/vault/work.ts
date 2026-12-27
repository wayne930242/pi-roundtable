import type { TransactionSQL } from "bun";
import {
	agentRoomKey,
	isHelper,
	type PrivateToolTurn,
	SYSTEM_PRINCIPAL,
	ToolRefusal,
	type TurnHandle,
} from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { teamOf } from "../pocket/access.ts";
import type { Scope } from "../pocket/store.ts";
import type { VaultUse } from "./types.ts";

export interface VaultWork {
	scope: Scope;
	agent: string;
	channel: string;
	handle: TurnHandle;
	identity: string;
	view: VaultUse["work"];
	assignment: number | null;
	lock(tx: TransactionSQL): Promise<string | undefined>;
	veto(): string | undefined;
}

const denied = () =>
	new ToolRefusal(
		"Ask in the main conversation or in a task assigned by its owner.",
	);

/** The turn, not tool arguments, identifies the person, assignment and knight. */
export async function vaultWork(
	host: OwnerAppOptions,
	turn: PrivateToolTurn,
): Promise<VaultWork> {
	const { speaker, agent, handle, channel } = turn;
	const owner = speaker?.principalId;
	const team = teamOf(host);
	if (
		!team ||
		!owner ||
		owner === SYSTEM_PRINCIPAL ||
		speaker.tier !== "owner" ||
		!handle ||
		handle.cause ||
		handle.generated ||
		!turn.waitForOwner ||
		turn.byMessage === undefined ||
		!agent ||
		agent.group !== undefined ||
		agent.home !== channel ||
		agent.session !== channel ||
		turn.helperHandoff
	)
		throw denied();
	const name = agent.name;
	const directory = host.agents.directory;
	const seat = directory.agent(name);
	if (seat?.status !== "active" || isHelper(seat) || !seat.createdAt)
		throw denied();
	const birth = seat.createdAt.getTime();
	const work = agent.task ? await host.taskLedger?.ownWork?.(turn) : undefined;
	if (
		agent.task
			? !work
			: !turn.byMessage ||
				turn.provenance ||
				host.agents.team.coordinator() !== name ||
				agentRoomKey(host.surface, name) !== channel
	)
		throw denied();
	function veto() {
		if (turn.signal?.aborted) return "stopped";
		if (handle?.generated || handle?.cause) return "ended";
		if (
			teamOf(host) !== team ||
			(!work && host.agents.team.coordinator() !== name)
		)
			return "reassigned";
		const current = directory.agent(name);
		if (
			current?.status !== "active" ||
			isHelper(current) ||
			current.createdAt?.getTime() !== birth
		)
			return "reassigned";
		return undefined;
	}
	return {
		scope: { team, owner },
		agent: name,
		channel,
		identity: speaker.id,
		handle,
		view: work
			? { kind: "task", id: work.taskId, title: work.title }
			: { kind: "direct" },
		assignment: work?.assignmentVersion ?? null,
		veto,
		async lock(tx) {
			if (work && !(await work.lock(tx))) return "reassigned";
			const manage = host.taskLedger?.entryHooks?.canManage;
			if (!manage || !(await manage(tx, owner))) return "login";
			return veto();
		},
	};
}
