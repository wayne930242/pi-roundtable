import { expect, test } from "bun:test";
import { SQL } from "bun";
import { describeDb, testDatabaseUrl } from "pi-roundtable/testing";
import { WebSessions } from "./sessions.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describeDb("idle limit during a pending session recheck", () => {
	for (const days of [1, 30]) {
		test(`an older read cannot undo a visit under a ${days}-day policy`, async () => {
			const sql = new SQL(testDatabaseUrl);
			try {
				await WebSessions.migration.up(sql);
				let clock = Date.now();
				const now = () => clock;
				const original = new WebSessions(sql, { days: 30, now });
				const { token, session } = await original.create(
					{ provider: "idp", subject: "ada", name: "Ada" },
					"p-ada",
				);
				// Deliver the first real query result only after the visit commits.
				let pending = true;
				const delayed = new Proxy(sql, {
					apply(target, receiver, args) {
						const result = Reflect.apply(target, receiver, args);
						if (!pending) return result;
						pending = false;
						return result.then(async (rows: unknown) => {
							clock += HOUR;
							expect((await sessions.touch(token))?.id).toBe(session.id);
							return rows;
						});
					},
				});
				const sessions = new WebSessions(delayed, { days, now });
				const watch = sessions.watch(session);
				try {
					expect(await sessions.alive(session.id)).toBe(true);
					clock += days * DAY - 1;
					expect(watch.veto()).toBe(false);
					clock++;
					expect(watch.veto()).toBe(true);
				} finally {
					watch.close();
					await original.end(token);
				}
			} finally {
				await sql.close();
			}
		});
	}
});
