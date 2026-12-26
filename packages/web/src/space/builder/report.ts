import type { HelperRun } from "pi-roundtable";
import type { PlanFault } from "../api-types.ts";
import { BUILDER } from "./limits.ts";
import type { Scope, TurnRow } from "./plan.ts";
import type { BuilderHost, BuilderRuns } from "./runs.ts";
import { turnOf } from "./turns.ts";

const help: Record<PlanFault, string> = {
	changed: "The drawing needs his approval. Ask him to check it on the page.",
	no_idea: "The Builder could not draw that. Try other words.",
	no_answer: "The model did not answer. Try later.",
	no_model: "The model is missing. Ask him to check its settings.",
	cut: "The build was interrupted twice. Try later.",
	too_slow: "The build took too long. Ask for less at a time.",
	queue_timeout: "The checker took too long. Try later.",
	moved: "Another version went live. Read it and ask again.",
	archived: "The Space is archived. Only he can restore it.",
	signed_out: "The owner's access ended. Ask him to check it.",
	knight_off:
		"The knight who asked is no longer active. Ask him to choose another.",
	knight_gone: "A knight in the drawing is gone. Choose another.",
	schedule_gone: "A schedule is gone. Ask for a different one.",
	source_gone: "A source is gone. Ask for a different one.",
	unfit: "The drawing no longer passes checks. Try other words.",
	not_working: "A control did not work. Ask for another way.",
	no_tester: "The checker is unavailable. Try later.",
	too_many: "There is no more room. Ask him to archive a Space.",
	unavailable: "The Builder is unavailable. Try later.",
};
const failed = (why: PlanFault | null = null) => ({
	ok: false,
	text: `Nothing changed. ${help[why ?? "unavailable"]}`,
});

/** Return only the Builder's answer. In particular, no audience names, drawing,
 * disclosure, record, prompt or error details belong in the knight's room. */
function reportOf(
	row: TurnRow,
	on: string,
	linkOf: (id: string) => string,
): Awaited<HelperRun["report"]> {
	const { body } = row;
	const { plan, live, outcome } = body;
	if (!outcome && row.kind === "say")
		return {
			ok: true,
			outcome: "question",
			text: `It asks: ${JSON.stringify(body.text)}. Answer with helper_create, preset space-builder, on "${on}", and the answer as task. If you do not know, ask the person.`,
		};
	switch (outcome?.state ?? row.state) {
		case "live": {
			if (!live || !plan) return failed();
			const parts =
				plan.sketched?.parts
					.map(
						(title) =>
							` Its part ${JSON.stringify(title)} shows only in Chrome on a computer.`,
					)
					.join("") ?? "";
			return {
				ok: true,
				text: `Built ${JSON.stringify(plan.name)} (${live.space}), version ${live.version}: ${plan.did}. ${linkOf(live.space)} He can go back a version or archive it there.${parts}`,
			};
		}
		case "open": {
			const button = outcome?.waiting === "button";
			const reason = button
				? "It has a button that speaks or starts work in his name"
				: "It would change what others see";
			const details =
				button && plan?.buttons?.length
					? ` The page says:\n${plan.buttons.map((line) => JSON.stringify(line)).join("\n")}\n`
					: " ";
			return {
				ok: true,
				outcome: "waiting",
				text: `Not live. ${reason}, so it waits for his press on the page.${details}${linkOf(on)} Tell him it waits for him.`,
			};
		}
		case "stopped":
			if (!outcome?.byOwner)
				return {
					ok: false,
					text: "The job was stopped. Nothing changed. Do not start it again unless he asks.",
				};
			return {
				ok: false,
				outcome: "stopped",
				text: "He stopped it. Do not start it again unless he asks.",
			};
		default:
			return failed(outcome ? outcome.why : row.why);
	}
}

/** Subscribe before the first read. A wake that races a read must still cause a
 * second read. Other processes cannot wake us; look again every five seconds. */
export async function watchJob(
	{ app }: BuilderHost,
	runs: BuilderRuns,
	scope: Scope,
	id: string,
	on: string,
	linkOf: (id: string) => string,
) {
	return watchForReport(
		runs,
		id,
		async () => {
			const row = await turnOf(app.database, scope, id);
			if (!row) return failed();
			if (
				!row.body.grant ||
				(row.state !== "thinking" && row.state !== "building")
			)
				return reportOf(row, on, linkOf);
		},
		() =>
			app.logger.warn(
				{ plan: id },
				"the Builder's report was not read; looking again",
			),
	);
}

export async function watchForReport(
	runs: Pick<BuilderRuns, "listen" | "stopped">,
	id: string,
	read: () => Promise<Awaited<HelperRun["report"]> | undefined>,
	warn: () => void,
) {
	let next = Promise.withResolvers<void>();
	const off = runs.listen(id, () => next.resolve());
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		while (!runs.stopped) {
			const result = await read().catch(warn);
			if (result) return result;
			timer = setTimeout(next.resolve, BUILDER.watchMs);
			await next.promise;
			clearTimeout(timer);
			next = Promise.withResolvers<void>();
		}
	} finally {
		clearTimeout(timer);
		off();
	}
	return {
		ok: false,
		text: "The Builder's result could not be read. Check the page before asking again.",
	};
}
