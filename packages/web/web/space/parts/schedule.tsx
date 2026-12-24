import { whenOf } from "../../../src/space/clock.ts";
import { Icon } from "../../components/icons.tsx";
import { Switch } from "../../components/switch.tsx";
import { useConfig } from "../../lib/config.ts";
import { translate as t } from "../../lib/messages.ts";
import { scheduleStatus } from "../../lib/schedule-status.ts";
import { canPress, press } from "../press.ts";
import { useSpace } from "../space-context.ts";
import { PartHead } from "./bits.tsx";
import type { PartView } from "./registry.tsx";

export function SchedulePart({ el, schedule }: PartView<"Schedule">) {
	const space = useSpace();
	const { timeZone } = useConfig();
	const found = space.view?.schedules[schedule];
	if (!found)
		return <p className="space-small">{t("This schedule is gone.")}</p>;
	const { title, nextRun, lastRun, lastStatus } = found;
	const paused = found.paused === true;
	const off = !canPress("schedule") || Boolean(space.view?.archivedAt);
	const act = (what: "pause" | "resume" | "run") =>
		void press(space, { kind: "schedule", el, act: what });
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
				<button
					type="button"
					className="secondary"
					disabled={off || paused}
					onClick={() => act("run")}
				>
					{t("Run now")}
				</button>
			) : null}
		</>
	);
}
