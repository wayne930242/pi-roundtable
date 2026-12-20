import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { ORIGIN } from "../testing/app-host.ts";
import { managedWeb, need } from "../testing/managed-web.ts";
import { fakePushService, receiver } from "../testing/push.ts";

const endpoint = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;
describeDb("approval push", () => {
	for (const revoked of [false, true])
		test(`one original push per device; only the eligible login gets a locator, revoked=${revoked}`, async () => {
			const delivery = fakePushService();
			const h = await managedWeb(true, { push: delivery.fetch });
			try {
				const subscribe = async (id: string) => {
					const device = await receiver();
					const response = await fetch(
						"http://localhost/console/api/push/subscriptions",
						{
							unix: h.socketPath,
							keepalive: false,
							method: "POST",
							headers: {
								origin: ORIGIN,
								"x-actor": id,
								"content-type": "application/json",
							},
							body: JSON.stringify(device.subscription(endpoint(id))),
						},
					);
					await response.text();
					expect(response.status).toBe(200);
					return device;
				};
				const ada = await subscribe("owner"),
					bob = await subscribe("owner2");
				await h.open("owner2");
				h.state.speakerOnly = true;
				const read = h.api.read.bind(h.api);
				let ref: string | undefined;
				h.api.read = async (...args) => {
					const card = await read(...args);
					if (card) {
						ref = card.ref;
						h.state.excluded = revoked;
					}
					return card;
				};
				await h.issue();
				const deadline = Date.now() + 5000;
				while (delivery.posts.length < 2 && Date.now() < deadline)
					await Bun.sleep(10);
				expect(delivery.posts).toHaveLength(2);
				const received = await ada.open(
					need(delivery.posts.find((p) => p.url === endpoint("owner"))).body,
				);
				const other = await bob.open(
					need(delivery.posts.find((p) => p.url === endpoint("owner2"))).body,
				);
				expect(ref).toBeTruthy();
				expect(other).not.toHaveProperty("approval");
				expect(JSON.stringify(other)).not.toContain(need(ref));
				if (revoked) expect(received).not.toHaveProperty("approval");
				else {
					expect(received).toMatchObject({ kind: "card", approval: ref });
					expect(received).not.toHaveProperty("body");
					expect(JSON.stringify(received)).not.toContain("Sample");
				}
				expect(h.effects).toHaveLength(0);
			} finally {
				await h.close();
			}
		}, 30000);
});
