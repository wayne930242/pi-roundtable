import type { TransactionSQL } from "bun";
import { HttpError } from "../../app/api-http.ts";
import { missing } from "../../app/task-http.ts";
import type { GuestAsk, GuestDesk, GuestSeat } from "../../guests/desk.ts";
import { json } from "../../http.ts";
import { teamOf } from "../../pocket/access.ts";
import { type SpaceReader, spacesOf } from "../access.ts";
import { FrameTrials } from "../frame/trial-server.ts";
import { addInput, dataInput } from "../input.ts";
import type { OwnerDesk } from "../owner-routes.ts";
import { partFrame } from "../part-frame.ts";
import { RecordStore, type Telling } from "../records.ts";
import { SpaceError } from "../refusal.ts";
import { keepSession, sessionOf, signOut, stillHere } from "./session-store.ts";
import { bindGuest, isGuest, lockGuest } from "./store.ts";

/** No app dispatch, task book, tier, principal or general-purpose SQL on the public side. */
export function guestDesk(
	{
		host,
		definitions,
		views,
		sync,
	}: Pick<OwnerDesk, "host" | "definitions" | "views" | "sync">,
	telling: Telling,
): GuestDesk {
	const { database: sql } = host;
	const config = host.spaces?.guests;
	if (!config) throw missing();
	const team = () => {
		const current = teamOf(host);
		if (!current) throw missing();
		return current;
	};
	const trials = new FrameTrials();
	const session = (hash: string, consume: boolean, named?: string | null) =>
		sessionOf(sql, team(), hash, consume, config, named);

	async function serve(seat: GuestSeat, ask: GuestAsk, request: Request) {
		const { id: me, team: here, name } = seat;
		if (!isGuest(me) || team() !== here) throw missing();
		const reader: SpaceReader = {
			...spacesOf(here, me, { own: false, shared: { resting: () => [] } }),
			owns: false,
			identity: null,
			async check(tx: TransactionSQL) {
				if (
					team() !== here ||
					!(await lockGuest(tx, here, me, "active")) ||
					!(await stillHere(tx, seat)) ||
					request.signal.aborted
				)
					throw missing();
				// Recheck the owner's role inside the write, not just on the way in.
				if ("id" in ask) await reader.see(tx, ask.id);
			},
		};
		if (ask.kind === "shelf") return json(await views.shelf(reader, false));
		if (ask.kind === "view")
			return json(await views.view(reader, ask.id, undefined));
		if (ask.kind === "data") {
			await reader.see(sql, ask.id);
			return json(await views.data(reader, ask.id, dataInput(request.url)));
		}
		if (ask.kind === "frame") return partFrame(sql, definitions, reader, ask);
		if (ask.kind === "add") {
			const space = await reader.see(sql, ask.id);
			const act = await addInput(request);
			const { saved, again } = await new RecordStore(
				sql,
				reader,
				{ id: me, name, via: "page" },
				definitions,
				telling,
			).write(ask.id, act);
			if (!again) sync.changed([space.owner], ask.id);
			return json(saved);
		}
		if (!(await reader.shared(sql)).length) throw missing();
		const who = `${here} ${me}`;
		if (ask.kind === "trial") {
			const page = trials.page(who, ask.test, ask.frame);
			if (page) return new Response(page.body, { headers: page.headers });
		} else if (ask.kind === "start" || ask.kind === "finish") {
			const result =
				ask.kind === "start" ? trials.start(who) : trials.finish(who, ask.test);
			if (result) return json(result);
		}
		throw missing();
	}
	return {
		arrived: (frame) => trials.arrived(frame),
		session,
		logout: (seat) => signOut(sql, seat),
		async signIn(claims, hash, previous) {
			const here = team();
			const made = await sql.begin(async (tx) => {
				const guest = await bindGuest(tx, here, config, claims);
				if (!guest) return;
				await keepSession(tx, here, guest, hash, previous);
				return guest;
			});
			if (!made) return false;
			for (const { owner, space } of made.changed) sync.changed([owner], space);
			return true;
		},
		async serve(seat, ask, request) {
			let result: Response;
			try {
				result = await serve(seat, ask, request);
			} catch (error) {
				if (error instanceof SpaceError)
					result = json(error.body, error.status);
				else if (error instanceof HttpError)
					result = new Response(null, { status: 404 });
				else throw error;
			}
			// A long reading may have outlived the invitation, the session or the share.
			const now = await session(seat.hash, true, seat.id);
			if ("code" in now) return json(now, 401);
			if (now.id !== seat.id || seat.team !== team())
				return new Response(null, { status: 404 });
			if ("id" in ask && result.ok) {
				const reach = spacesOf(seat.team, seat.id, {
					own: false,
					shared: { resting: () => [] },
				});
				if (!(await reach.see(sql, ask.id).catch(() => undefined)))
					return new Response(null, { status: 404 });
			}
			return result;
		},
	};
}
