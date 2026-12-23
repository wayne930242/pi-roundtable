import { ScheduleError, type Speaker, taskConversationOf } from "pi-roundtable";
import type { SchedulesView, ScheduleView } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { bad, bodyOf, HttpError } from "./api-http.ts";

import type { AppApiOptions } from "./routes-options.ts";

/** The schedules pane: the owners see every schedule, anyone else their own. */
export class ScheduleApi {
	readonly #options: Pick<
		AppApiOptions,
		"schedules" | "rooms" | "identity" | "changed" | "tasks"
	>;
	readonly #owner: (admission: Authenticated) => Promise<Speaker>;

	constructor(
		options: Pick<
			AppApiOptions,
			"schedules" | "rooms" | "identity" | "changed" | "tasks"
		>,
		owner: (admission: Authenticated) => Promise<Speaker>,
	) {
		this.#options = options;
		this.#owner = owner;
	}

	/** Whether a schedule is the visitor's own: its creator id names their principal. */
	async #ownSchedule(
		createdById: string,
		principalId: string,
	): Promise<boolean> {
		if (createdById === principalId) return true;
		// A schedule from 0.8 names its creator by a user id that the backfill made a principal's id.
		return (
			(await this.#options.identity.principal(createdById))?.id === principalId
		);
	}

	async schedules(
		request: Request,
		id: string | undefined,
		admission: Authenticated,
		depth: number,
	): Promise<Response> {
		const { method } = request;
		if (depth > 3) throw new HttpError(404, "There is no such schedule.");
		const { schedules, rooms } = this.#options;
		if (!schedules) throw new HttpError(404, "This pane is not served.");
		const { tier, principal } = admission.visitor;
		const owner = tier === "owner";
		if (method === "GET" && !id) {
			const all = await schedules.all();
			const conversations = all.flatMap(
				({ channel }) => taskConversationOf(channel) ?? [],
			);
			const tasks =
				owner && conversations.length
					? await this.#options.tasks?.schedulePlaces(
							request,
							admission,
							await this.#owner(admission),
							conversations,
						)
					: undefined;
			const views: ScheduleView[] = [];
			for (const schedule of all) {
				// The owners see every schedule; anyone else sees their own, and no room of the owners.
				if (
					!owner &&
					!(await this.#ownSchedule(schedule.createdById, principal.id))
				)
					continue;
				const conversation = taskConversationOf(schedule.channel);
				const task =
					conversation === undefined
						? undefined
						: (tasks?.get(conversation) ?? null);
				const room = owner ? await rooms.resolve(schedule.channel) : undefined;
				views.push({
					id: schedule.id,
					...(room ? { room: room.key } : {}),
					...(task !== undefined && { task }),
					channel: schedule.channel,
					label: room?.displayName ?? (task?.title || schedule.channel),
					title: schedule.title,
					prompt: schedule.prompt,
					recurrence: schedule.recurrence,
					nextRun: schedule.paused ? null : schedule.nextRun.toISOString(),
					...(schedule.paused && { paused: true }),
					...(schedule.lastRun
						? { lastRun: schedule.lastRun.toISOString() }
						: {}),
					...(schedule.lastStatus ? { lastStatus: schedule.lastStatus } : {}),
					createdBy: schedule.createdByName,
				});
			}
			return json({ schedules: views } satisfies SchedulesView);
		}
		if ((method === "DELETE" || method === "PATCH") && id) {
			const number = Number(id);
			if (!Number.isInteger(number)) throw bad("The schedule id is a number.");
			const found = await schedules.get(number);
			if (
				!found ||
				(!owner && !(await this.#ownSchedule(found.createdById, principal.id)))
			)
				throw new HttpError(404, "There is no such schedule.");
			if (method === "PATCH") {
				const body = await bodyOf(request);
				if (typeof body.paused !== "boolean" || Object.keys(body).length !== 1)
					throw bad("Choose pause or resume.");
				try {
					const changed = await schedules.update(found.channel, number, {
						paused: body.paused,
					});
					if (!changed) throw new HttpError(404, "There is no such schedule.");
					// A store of the host's own may know no pause and pass the word over.
					if (body.paused && !changed.paused)
						throw new HttpError(
							501,
							"This host cannot pause schedules. The schedule still runs.",
						);
					if (!body.paused && changed.paused)
						throw new HttpError(
							409,
							"The schedule changed. Reload and try again.",
						);
				} catch (error) {
					if (!(error instanceof ScheduleError)) throw error;
					if (
						error.message ===
						"That time has passed. Set a new time before resuming."
					)
						throw new HttpError(
							409,
							"That time has passed. Ask a knight to set a new time before resuming.",
						);
					throw new HttpError(
						409,
						"The schedule changed. Reload and try again.",
					);
				}
			} else if (!(await schedules.remove(number)))
				throw new HttpError(404, "There is no such schedule.");
			this.#options.changed();
			return json({ ok: true });
		}
		throw new HttpError(405, "Method not allowed.");
	}
}
