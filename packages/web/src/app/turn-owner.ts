import type { TransactionSQL } from "bun";
import {
	type PrivateToolTurn,
	SYSTEM_PRINCIPAL,
	ToolRefusal,
} from "pi-roundtable";
import { teamOf } from "../pocket/access.ts";
import type { OwnerAppOptions } from "./app-options.ts";

/** What a refusal says of the owner's things that a tool is for, such as his notebook. */
export interface OwnerRefusals {
	/** The turn acts for no owner. */
	noOwner: string;
	/** It names no person, and the host has not just one owner. */
	notOneOwner: string;
	notServed: string;
}

/** Whose things a turn reaches, and what must still hold when a change of them is kept. */
export interface TurnOwner {
	scope: { team: string; owner: string };
	/** Runs last in the transaction of the change, and throws to undo it. */
	check(tx: TransactionSQL): Promise<void>;
}

type Host = Pick<OwnerAppOptions, "agents" | "identity" | "taskLedger">;

/**
 * The owner a turn acts for: the one who speaks in it, or for a turn of the host itself its one
 * owner. No tool names an owner. A tool calls this before it checks what it was asked, for only then
 * does a turn of the host itself read why it was refused.
 */
export async function turnOwner(
	host: Host,
	turn: PrivateToolTurn,
	said: OwnerRefusals,
): Promise<TurnOwner> {
	const owner = await ownerOf(host, turn, said);
	const team = teamOf(host);
	if (!team) throw new ToolRefusal(said.notServed);
	return {
		scope: { team, owner },
		check: async (tx) => {
			// It locks the role until the commit; a ledger without it leaves the cached tier to go by.
			const canManage = host.taskLedger?.entryHooks?.canManage;
			const owns = canManage
				? await canManage(tx, owner)
				: (await host.identity.tierOf(owner)) === "owner";
			if (!owns) throw new ToolRefusal(said.noOwner);
			// The last thing before the change is kept, so Stop pressed until then leaves nothing.
			if (turn.signal?.aborted)
				throw new ToolRefusal("The turn was stopped. Nothing was changed.");
		},
	};
}

/** Whom the turn acts for. Before any refusal it lets the host's own turn read what the call comes to. */
async function ownerOf(
	{ identity }: Host,
	turn: PrivateToolTurn,
	{ noOwner, notOneOwner }: OwnerRefusals,
): Promise<string> {
	const { speaker } = turn;
	if (speaker?.principalId !== SYSTEM_PRINCIPAL) {
		if (speaker?.tier !== "owner") throw new ToolRefusal(noOwner);
		return speaker.principalId;
	}
	// The host's own turn, such as a Webhook post's, says of no one that it is theirs.
	const keepForHost = () => turn.keepPrivate(SYSTEM_PRINCIPAL, { host: true });
	if (speaker.tier !== "owner") {
		keepForHost();
		throw new ToolRefusal(noOwner);
	}
	const owners = await identity.owners().catch((error: unknown) => {
		keepForHost();
		throw error;
	});
	const [owner, ...others] = owners.filter((one) => !one.disabled);
	if (!owner || others.length) {
		keepForHost();
		throw new ToolRefusal(notOneOwner);
	}
	// Another owner may come later: from then on no turn of the host reads what is this one's.
	turn.keepPrivate(owner.id, { host: "sole-owner" });
	return owner.id;
}
