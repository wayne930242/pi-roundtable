import { expect, test } from "bun:test";
import { describeDb } from "../testing/database.ts";
import {
	commitReplies,
	managedFixture,
	press,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";
import { managedTransaction } from "./managed-leases.ts";

const barrier = () => Promise.withResolvers<void>();
type Fixture = Awaited<ReturnType<ReturnType<typeof managedFixture>>>;

async function pins(f: Fixture, ref: string) {
	const rows =
		await f.sql`SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted
		AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND objsubid=1
		AND classid=((hashtextextended(${ref},359)>>32)&4294967295)::oid
		AND objid=(hashtextextended(${ref},359)&4294967295)::oid`;
	return rows.length;
}

async function settled(f: Fixture, ref: string) {
	await f.sql.begin(async (tx) => {
		await tx`SELECT pg_advisory_xact_lock(hashtextextended(${ref},359))`;
	});
	expect(await pins(f, ref)).toBe(0);
}

describeDb("a disposed executor's queued decisions", () => {
	const make = managedFixture();
	for (const order of ["read-first", "retire-first"]) {
		test(`${order}: the first read seals the same stale receipt before the queue advances`, async () => {
			const f = await make();
			const card = required((await f.issue())[0]);
			const request = press(card);
			const release = barrier();
			const occupied = f.queue.run(f.key, () => release.promise);
			const waits = [0, 1, 2].map(() => ({
				ready: barrier(),
				resume: barrier(),
			}));
			const first = required(waits[0]);
			let blockers: Promise<unknown>[] = [];
			try {
				expect(f.sql.options.max).toBe(4);
				expect((await f.service().decide(sam, request))?.phase).toBe("queued");
				expect((await f.peer().service.read(sam, card.ref))?.phase).toBe(
					"queued",
				);
				expect(await pins(f, card.ref)).toBe(1);
				// Occupy all three managed lanes. Disposal must queue its cleanup on
				// lane zero; the reader can use either of the other lanes first.
				blockers = waits.map((wait) =>
					managedTransaction(f.sql, async () => {
						wait.ready.resolve();
						await wait.resume.promise;
					}),
				);
				await Promise.all(waits.map((w) => w.ready.promise));
				f.restart();
				const api = f.service();
				for (const w of waits.slice(1)) w.resume.resolve();
				await Promise.all(blockers.slice(1));
				if (order === "retire-first") {
					first.resume.resolve();
					await settled(f, card.ref);
				}
				const view = await api.read(sam, card.ref);
				expect(await pins(f, card.ref)).toBe(Number(order === "read-first"));
				first.resume.resolve();
				await settled(f, card.ref);
				const receipt = await api.decide(sam, request);
				expect(receipt?.phase).toBe("stale");
				expect((await api.read(sam, card.ref))?.phase).toBe("stale");
				expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
				expect(view?.target).toBeUndefined();
				expect(view?.phase).toBe("stale");
				expect(view?.decision).toEqual(receipt?.decision);
			} finally {
				for (const w of waits) w.resume.resolve();
				await Promise.all(blockers);
				release.resolve();
				await occupied;
				await f.drain();
				expect(f.effects).toHaveLength(0);
			}
		});
	}
	test("the commit reply can outlive the owner, not the queued ticket", async () => {
		const f = await make();
		const card = required((await f.issue())[0]);
		const committed = barrier(),
			resume = barrier();
		using hook = commitReplies(f.sql);
		f.state.check = async (event, tx) => {
			if (event.kind === "decide")
				hook.replies.set(tx, async () => {
					committed.resolve();
					await resume.promise;
				});
		};
		const approval = f.service().decide(sam, press(card));
		try {
			await committed.promise;
			f.restart();
			expect((await f.service().read(sam, card.ref))?.phase).toBe("stale");
		} finally {
			resume.resolve();
			await approval;
			await settled(f, card.ref);
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
	});
	test("another executor keeps its ticket and Stop on the same queue and pool", async () => {
		const f = await make(),
			peer = f.peer().service;
		const cards = await f.issue(2);
		const gone = required(cards[0]),
			live = required(cards[1]);
		const release = barrier(),
			occupied = f.queue.run(f.key, () => release.promise);
		try {
			await f.service().decide(sam, press(gone));
			await peer.decide(sam, press(live));
			f.restart();
			expect((await f.service().read(sam, live.ref))?.phase).toBe("queued");
			expect((await peer.control(sam, live))?.target).toBe(live.target);
			expect(await pins(f, live.ref)).toBe(1);
			expect((await peer.stop(sam, stop(live)))?.phase).toBe("stopped");
			await settled(f, live.ref);
			await settled(f, gone.ref);
			expect((await peer.read(sam, gone.ref))?.phase).toBe("stale");
		} finally {
			release.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
	});
	for (const phase of ["dispatched", "stopping"] as const) {
		test(`${phase}: the pin outlives disposal until the tool returns`, async () => {
			const f = await make();
			const card = required((await f.issue())[0]);
			const entered = barrier(),
				resume = barrier();
			f.state.effect = async () => {
				entered.resolve();
				await resume.promise;
			};
			try {
				await f.service().decide(sam, press(card));
				await entered.promise;
				if (phase === "stopping") await f.service().stop(sam, stop(card));
				f.restart();
				expect((await f.service().read(sam, card.ref))?.phase).toBe(phase);
				expect(await pins(f, card.ref)).toBe(1);
			} finally {
				resume.resolve();
				await f.drain();
			}
			await settled(f, card.ref);
			expect(f.effects).toHaveLength(1);
		});
	}
});
