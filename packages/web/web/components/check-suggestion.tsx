import type { StandingRecurrence } from "pi-roundtable";
import { installStyle } from "../lib/lazy-style.ts";
import { translate as t } from "../lib/messages.ts";
import { useCoordinatorName } from "../lib/task-check.ts";
import { describeRecurrence } from "../pages/schedules.tsx";
import css from "../styles/task-check.css" with { type: "text" };
import { useKnight } from "./campaign-history.tsx";

/** One style for every part of a check, wherever it stands. */
export const useCheckStyle = () => installStyle("task-check", css);

export const times = (schedules: readonly StandingRecurrence[]) =>
	schedules.map((one) => describeRecurrence(one)).join("\n");

/** What the coordinator would do otherwise than the owner chose, and why. The choice stays the owner's. */
export function Suggestion({
	reason,
	knight,
	schedules,
	use,
}: {
	reason: string | undefined;
	/** Another knight than the one chosen. */
	knight: string | undefined;
	/** Other times than the ones chosen. */
	schedules: readonly StandingRecurrence[] | undefined;
	use(): void;
}) {
	useCheckStyle();
	const coordinator = useCoordinatorName();
	const { name } = useKnight(knight ?? null);
	if (!reason && !knight && !schedules) return null;
	return (
		<div className="check-suggestion">
			<strong>{t("{name} suggests", { name: coordinator })}</strong>
			{knight && <p>{name}</p>}
			{schedules && <p className="check-text">{times(schedules)}</p>}
			{reason && <p className="check-text">{reason}</p>}
			{(knight || schedules) && (
				<button type="button" className="secondary" onClick={use}>
					{t("Use this suggestion")}
				</button>
			)}
		</div>
	);
}
