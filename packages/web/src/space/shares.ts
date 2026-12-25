import type { SQL } from "bun";
import type { SpaceAccess } from "./access.ts";
import { isGuest, lockGuest } from "./guests/store.ts";
import { grantsOf } from "./people.ts";
import { leaveReceipt, markOf, receiptOf } from "./receipts.ts";
import { SpaceError } from "./refusal.ts";
import type { SpaceNow } from "./share-types.ts";
import { stopReturn } from "./shelving.ts";

/**
 * How it stands by now, with who sees it by id. `again`: that was done before under this very id.
 * `ended`: he saw it until now.
 */
type ShareSet = SpaceNow & { again: boolean; ended: boolean };

/**
 * The only writer of who sees a Space, but for its archive. It locks the Space, so that a write of
 * that person's is kept before he is gone, or not at all.
 */
export class ShareStore {
	constructor(
		private readonly sql: SQL,
		private readonly access: SpaceAccess,
	) {}

	/** Lets a person see it, or no more. */
	set(
		id: string,
		{ person, sees }: { person: string; sees: boolean },
		requestId: string,
	): Promise<ShareSet> {
		const { team, me } = this.access;
		return this.sql.begin(async (tx) => {
			const space = await this.access.lock(tx, id);
			const asked = markOf(id, "share", person, sees);
			const again =
				(await receiptOf(tx, this.access, requestId, asked)) !== undefined;
			let ended = false;
			if (!again) {
				if (sees && space.archivedAt) throw new SpaceError("archived");
				if (
					sees &&
					isGuest(person) &&
					!(await lockGuest(tx, team, person, { owner: me }))
				)
					throw new SpaceError("gone");
				if (sees)
					await tx`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id)
						VALUES (${team}, ${me}, ${id}, ${person}) ON CONFLICT DO NOTHING`;
				else {
					const rows =
						await tx`DELETE FROM web_space_shares WHERE team_id = ${team} AND owner_id = ${me}
						AND space_id = ${id} AND person_id = ${person} RETURNING 1`;
					ended = rows.length > 0;
					await stopReturn(tx, this.access.scope, id, person);
				}
				await tx`UPDATE web_spaces SET rev = rev + 1
					WHERE team_id = ${team} AND owner_id = ${me} AND id = ${id}`;
				await leaveReceipt(tx, this.access, requestId, asked, {});
			}
			const people = await grantsOf(tx, team, id);
			await this.access.check(tx);
			return {
				rev: again ? space.rev : space.rev + 1,
				archived: space.archivedAt !== null,
				people,
				again,
				ended,
			};
		}) as Promise<ShareSet>;
	}
}
