import { afterEach, expect, test } from "bun:test";
import { Roundtable } from "pi-roundtable";
import { silentLogger } from "pi-roundtable/testing";
import { type CodingResult, codingReport } from "./coding-desk.ts";
import { CODING, type CodingService, coding } from "./coding-plugin.ts";
import { gate, request } from "./testing/coding-fixture.ts";
import { change, fixture, git, removeTemp } from "./testing/repo-fixture.ts";

afterEach(removeTemp);

for (const phase of [
	"integrating",
	"cancelled",
	"timed out",
	"waiting for shipping",
]) {
	test(`shutdown admits the report turn while ${phase}`, async () => {
		const { shelf } = await fixture();
		const clone = await shelf.add(request().repo);
		const base = await git(clone, "rev-parse", "HEAD");
		const started = gate<void>();
		const ready = gate<void>();
		const release = gate<void>();
		const results: CodingResult[] = [];
		let report: (result: CodingResult) => Promise<void>;
		let service: CodingService | undefined;
		const host = new Roundtable(
			{
				logger: silentLogger(),
				drain: { intervalMs: 1, limitMs: 1, abortGraceMs: 3000 },
			},
			[
				coding({
					shelfDir: shelf.dir,
					model: "faux/default",
					timeoutMs: phase === "timed out" ? 10 : 30000,
					worker: {
						async run(job, signal) {
							started.resolve();
							if (phase === "cancelled" || phase === "timed out") {
								signal.addEventListener("abort", () => ready.resolve(), {
									once: true,
								});
								await release.promise;
							} else {
								await change(job.dir);
								if (phase === "waiting for shipping") ready.resolve();
							}
							return "Finished the change.";
						},
					},
					onResult: (result) => report(result),
				}),
				{
					name: "probe",
					setup(context) {
						report = (result) =>
							context.queue.run(result.job.channel, async () => {
								results.push(result);
							});
						return {
							services: [
								{
									name: "probe",
									start() {
										service = context.services.get(CODING);
									},
								},
							],
						};
					},
				},
			],
		);
		let shipping: Promise<void> | undefined;
		try {
			await host.run();
			if (!service) throw new Error("missing coding service");
			const { desk, shelf: live } = service;
			if (phase === "integrating") {
				const integrate = live.integrate.bind(live);
				live.integrate = async (tree) => {
					ready.resolve();
					await release.promise;
					return integrate(tree);
				};
			}
			if (phase === "waiting for shipping")
				shipping = desk.ship(request().repo, () => release.promise);
			// Release only when the host reaches the drain limit, never by elapsed time.
			const interrupt = desk.interrupt.bind(desk);
			desk.interrupt = () => {
				const told = interrupt();
				release.resolve();
				return told;
			};
			const job = await desk.start(request());
			await started.promise;
			if (phase === "cancelled") await desk.cancel(job.taskId, "Olive", 1);
			await ready.promise;
			await host.shutdown("SIGTERM");
			const [result] = results;
			expect(results).toHaveLength(1);
			if (!result) throw new Error("no report");
			const text = codingReport(result, "now");
			expect(text).not.toContain("wip:");
			expect(text).not.toContain("while the worker ran");
			if (phase === "cancelled" || phase === "timed out") {
				expect(text).toContain(
					phase === "cancelled" ? "cancelled by Olive" : "ran out of time",
				);
			} else {
				expect(result.outcome).toEqual({
					ok: true,
					report: "Finished the change.",
				});
			}
			expect(result.integration?.status).toBe(
				phase === "integrating" ? "merged" : "refused",
			);
			if (phase === "waiting for shipping") {
				expect(text).toContain("before integration");
				expect(result.commits).toEqual([
					expect.stringContaining("Add change.txt"),
				]);
				expect(await git(clone, "rev-parse", "HEAD")).toBe(base);
			}
		} finally {
			release.resolve();
			await shipping;
			await host.shutdown("test");
		}
	});
}
