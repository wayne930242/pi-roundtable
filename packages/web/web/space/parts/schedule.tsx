import type { ScheduleAct } from "../../../src/api-types.ts";
import { whenOf } from "../../../src/space/clock.ts";
import { Icon } from "../../components/icons.tsx";
import { Switch } from "../../components/switch.tsx";
import { useConfig } from "../../lib/config.ts";
import { translate as t } from "../../lib/messages.ts";
import { scheduleStatus } from "../../lib/schedule-status.ts";
import { useSpace } from "../space-context.ts";
import { PartHead } from "./bits.tsx";
import { Dots, PressNote } from "./press-note.tsx";
import type { PartView } from "./registry.tsx";

export function SchedulePart({ el, schedule }: PartView<"Schedule">) {
	const space = useSpace();
	const { timeZone } = useConfig();
	const found = space.view?.schedules[schedule];
	if (!found)
		return <p className="space-small">{t("This schedule is gone.")}</p>;
	const { title, nextRun, lastRun, lastStatus, asked } = found;
	const state = space.presses.of(el);
	const doing = state?.is === "busy" ? state.act : undefined;
	// The switch stands where he put it while the server is asked.
	const paused =
		doing === "pause" || (doing !== "resume" && found.paused === true);
	const off =
		Boolean(space.view?.archivedAt) ||
		state?.is === "busy" ||
		state?.is === "lost";
	const act = (what: ScheduleAct) => void space.presses.press(el, what);
	const going =
		asked === "running"
			? t("This run goes on now")
			: asked === "waiting" || doing === "run"
				? t("It is in line, and starts soon")
				: undefined;
	return (
		<>
			<PartHead title={title}>
				{space.owner ? (
					<Switch
						checked={!paused}
						label={t("{title} runs on time", { title })}
						disabled={off}
						onChange={(on) => act(on ? "resume" : "pause")}
					/>
				) : null}
			</PartHead>
			<p className="space-next">
				<Icon name="schedules" size={17} />
				<span>
					{paused || !nextRun ? (
						t("Paused. It does not run by itself.")
					) : (
						<>
							{t("Next run")} <b>{whenOf(nextRun, timeZone)}</b>
						</>
					)}
				</span>
			</p>
			<p className="space-small">
				{lastRun
					? t("Last run {when}: {result}", {
							when: whenOf(lastRun, timeZone),
							result: lastStatus ? scheduleStatus(lastStatus) : "—",
						})
					: t("It has not run yet.")}
			</p>
			{space.owner ? (
				<>
					{asked === "dropped" ? (
						<p className="space-small">
							{t("The run you asked for did not start.")}
						</p>
					) : null}
					<PressNote el={el} />
					{going ? (
						<p className="space-going" role="status">
							{going}
							<Dots />
						</p>
					) : state?.is === "lost" ? null : (
						<button
							type="button"
							className="secondary"
							disabled={off || paused}
							onClick={() => act("run")}
						>
							{t("Run now")}
						</button>
					)}
				</>
			) : null}
		</>
	);
}
