import { WorkLinks, WorkMenu } from "../components/work-menu.tsx";
import { translate as t } from "../lib/messages.ts";
import { useWorkVisit } from "../lib/work-return.ts";

const stay = (then: () => void) => then();

/** Everything the bar has no place for, as a root of its own. */
export default function SteadyMorePage() {
	const items = useWorkVisit()?.items ?? [];
	return (
		<div className="steady-more">
			<header className="steady-head">
				<h1>{t("More")}</h1>
			</header>
			<div className="steady-body">
				<WorkMenu items={items} leave={stay}>
					<WorkLinks leave={stay} />
				</WorkMenu>
			</div>
		</div>
	);
}
