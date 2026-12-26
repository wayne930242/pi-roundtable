import { ToolRefusal } from "pi-roundtable";
import { HttpError } from "../../app/api-http.ts";
import { teamOf } from "../../pocket/access.ts";
import { isUuid } from "../input.ts";
import { LIMITS } from "../limits.ts";
import { leaveReceipt, markOf, receiptOf } from "../receipts.ts";
import { SpaceError } from "../refusal.ts";
import { countSpaces } from "../store.ts";
import { checkDraft } from "./drafts.ts";
import { admitsKnight, type KnightAsk, knightWay } from "./knight-way.ts";
import { BUILDER } from "./limits.ts";
import { PlanError, type Scope } from "./plan.ts";
import { watchJob } from "./report.ts";
import type { BuilderHost, BuilderRuns } from "./runs.ts";
import {
	addAsked,
	busyIn,
	countHour,
	HeldTurn,
	lockTalk,
	settle,
	type Talk,
	talkName,
	turnOf,
} from "./turns.ts";

const missing = "There is no such Space. space_list tells which there are.";
function target(scope: Scope, on: string | undefined): Talk {
	if (!on)
		throw new ToolRefusal("Say which: `new`, or a Space's id from space_list.");
	if (on === "new")
		return { ...scope, space: null, draft: crypto.randomUUID() };
	const draft = on.startsWith("new:") && on.slice(4);
	if (isUuid(on)) return { ...scope, space: on };
	if (!isUuid(draft)) throw new ToolRefusal(missing);
	return { ...scope, space: null, draft };
}

interface Receipt {
	plan: string;
	on: string;
}

/** The only dispatch entry. The receipt and the two rows commit together. On replay
 * the draft may have moved, or the owner may already have acted on the drawing. */
export async function askKnight(
	host: BuilderHost,
	runs: BuilderRuns,
	job: KnightAsk,
	linkOf: (id: string) => string,
) {
	const { app, sync } = host;
	const { database } = app;
	const team = teamOf(app);
	if (!team || !admitsKnight(job))
		throw new ToolRefusal("Only an owner's own turn can ask the Builder.");
	if (runs.stopped || !isUuid(job.id))
		throw new ToolRefusal("The Builder is unavailable.");
	const { id, task, on, knight, via } = job;
	const owner = job.speaker.principalId;
	const scope = { team, owner };
	const talk = target(scope, on);
	if (
		!task.trim() ||
		!task.isWellFormed() ||
		task.includes("\0") ||
		[...task].length > LIMITS.talk
	)
		throw new ToolRefusal("Give the Builder a task of 1 to 2,000 characters.");
	const access = knightWay(app, scope, knight.name);
	const by = crypto.randomUUID();
	const mark = markOf("knight", knight.name, via, on, task);
	const start = async () => {
		await access.recheck();
		return database.begin(async (tx) => {
			const open = await lockTalk(tx, access, talk.space);
			const prior = await receiptOf<Receipt>(tx, access, id, mark);
			if (prior) {
				await access.check(tx);
				return { ...prior, again: true };
			}
			if (on !== "new") await checkDraft(tx, talk);
			if (open?.archivedAt) throw new ToolRefusal("This Space is archived.");
			if (await busyIn(tx, talk))
				throw new ToolRefusal(
					"The Builder is at work there. Put both changes in one task, or try again when it is done.",
				);
			if (!open && (await countSpaces(tx, access)) >= BUILDER.knightSpaces)
				throw new ToolRefusal(
					"He has 25 or more Spaces. Only he can use the remaining places.",
				);
			const [mine] =
				await tx`SELECT 1 FROM web_space_turns WHERE team_id=${team} AND owner_id=${owner}
				AND space_id IS NOT DISTINCT FROM ${talk.space}::uuid AND draft IS NOT DISTINCT FROM ${talk.draft ?? null}::uuid
				AND state='open' AND (NOT body ? 'asked' OR body ? 'again')
				AND greatest(at,to_timestamp((body->'again'->>-1)::float8)) > clock_timestamp()-interval '1 hour' LIMIT 1`;
			if (mine)
				throw new ToolRefusal(
					`He has a recent drawing there. Let him finish first. ${linkOf(talkName(talk))}`,
				);
			await countHour(tx, scope, true);
			const { plan } = await addAsked(tx, talk, {
				text: task,
				by,
				asked: { knight: knight.name, name: knight.displayName, job: id },
				grant: access.grant(via),
			});
			const receipt = { plan, on: talkName(talk) };
			await leaveReceipt(tx, access, id, mark, receipt);
			await access.check(tx);
			return { ...receipt, again: false };
		});
	};
	const receipt = await start().catch((error: unknown): never => {
		if (error instanceof HttpError && error.status === 404)
			throw new ToolRefusal(missing);
		if (error instanceof PlanError)
			throw new ToolRefusal(
				error.why === "knight_off"
					? "This knight is no longer active."
					: "The owner is no longer available.",
			);
		if (error instanceof SpaceError)
			throw new ToolRefusal(
				error.code === "too_often"
					? "His knights have asked the Builder ten times this hour. Try later."
					: error.message,
			);
		throw error;
	});
	const { plan } = receipt;
	if (!receipt.again) {
		runs.begin(new HeldTurn(scope, plan, by));
		sync.talked(owner, receipt.on);
	}
	return {
		report: watchJob(host, runs, scope, plan, receipt.on, linkOf),
		async stop() {
			const stopped = await database.begin(async (tx) => {
				const row = await turnOf(tx, scope, plan, true);
				if (
					!row?.body.grant ||
					row.body.asked?.job !== id ||
					row.step === "swap"
				)
					return false;
				await settle(tx, scope, plan, { state: "stopped" });
				return true;
			});
			if (stopped) {
				runs.halt(plan);
				sync.talked(owner, receipt.on);
			}
		},
	};
}
