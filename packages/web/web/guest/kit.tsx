import { dayOf, whenOf } from "../../src/space/clock.ts";
import { OPENS } from "../../src/space/parts.ts";
import { Icon } from "../components/icons.tsx";
import { useConfig } from "../lib/config.ts";
import { clock, today } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import type { PageKit } from "../space/page-kit.ts";
import { PartHead } from "../space/parts/bits.tsx";
import { useSpace } from "../space/space-context.ts";

function at(iso: string, zone: string) {
	const day = dayOf(iso, zone),
		time = clock(iso, zone);
	if (day === today(zone)) return t("Today {time}", { time });
	if (day === dayOf(new Date(Date.now() + 86400000).toISOString(), zone))
		return t("Tomorrow {time}", { time });
	return whenOf(iso, zone);
}
export const kit: PageKit = {
	useTalks: () => undefined,
	Button({ el, about, label, press }) {
		const action = useSpace().page?.els[el]?.on?.press;
		if (!action || !OPENS.has(action.do)) return null;
		return (
			<>
				{about ? <p className="space-small">{about}</p> : null}
				<button type="button" className="secondary" onClick={press}>
					{label}
				</button>
			</>
		);
	},
	Schedule({ schedule }) {
		const { timeZone } = useConfig();
		const item = useSpace().view?.schedules[schedule];
		if (!item)
			return <p className="space-small">{t("This schedule is gone.")}</p>;
		return (
			<>
				<PartHead title={item.title} />
				<p className="space-next">
					<Icon name="schedules" size={17} />
					<span>
						{item.paused || !item.nextRun ? (
							t("Paused. It does not run by itself.")
						) : (
							<>
								{t("Next run")} <b>{at(item.nextRun, timeZone)}</b>
							</>
						)}
					</span>
				</p>
				<p className="space-small">
					{item.lastRun
						? t("Last: finished {when}", { when: at(item.lastRun, timeZone) })
						: t("It has not run yet.")}
				</p>
			</>
		);
	},
};
