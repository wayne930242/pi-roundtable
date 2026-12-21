import { expect, test } from "bun:test";
import { WebSessions } from "../packages/web/src/auth/sessions.ts";
import { describeDb } from "./core/testing/database.ts";
import {
	managedFixture,
	press,
	requester,
	required,
} from "./core/testing/managed-fixture.ts";

describeDb("managed adapter lifetime", () => {
	const make = managedFixture();
	test("a real session watch outlives the response only for the winning ticket", async () => {
		const f = await make();
		await WebSessions.migration.up(f.sql);
		const sessions = new WebSessions(f.sql, { days: 1 });
		const { session } = await sessions.create(
			{ provider: "desk", subject: "7", name: requester.name },
			requester.principalId,
		);
		const watch = sessions.watch(session);
		let holders = 1;
		const release = () => {
			if (!--holders) watch.close();
		};
		const admission = Object.freeze({
			surface: "app",
			identity: requester.id,
			principalId: requester.principalId,
			current: () => !watch.veto(),
		});
		f.state.logins.set(admission, requester);
		const service = f.service();
		service.adapter("app", (proof) => proof === admission, {
			recheck: () => sessions.alive(session.id),
			retain() {
				holders++;
				return release;
			},
		});
		const request = press(required((await f.issue())[0]));
		const unblock = Promise.withResolvers<void>();
		const busy = f.queue.run(f.key, () => unblock.promise);
		try {
			expect((await service.decide(admission, request))?.phase).toBe("queued");
			expect((await service.decide(admission, request))?.phase).toBe("queued");
		} finally {
			release();
			unblock.resolve();
			await busy;
			await f.drain();
		}
		expect(f.effects).toHaveLength(1);
		expect(holders).toBe(0);
		expect(watch.veto()).toBe(true);
	});
});
