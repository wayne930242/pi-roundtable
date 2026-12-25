import { Failure } from "../../components/states.tsx";
import { translate as t } from "../../lib/messages.ts";

/** In the place of a list that is not here yet, or could not be read. */
export function Unread({ failed, again }: { failed: boolean; again(): void }) {
	return failed ? (
		<>
			<Failure message={t("This list could not be read.")} />
			<button type="button" className="secondary" onClick={again}>
				{t("Try again")}
			</button>
		</>
	) : (
		<div aria-busy="true">
			<span className="space-bone" />
		</div>
	);
}
