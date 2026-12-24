import type { Id } from "../../../src/space/types.ts";
import { translate as t } from "../../lib/messages.ts";
import { useSpace } from "../space-context.ts";
import { refusalText } from "../wording.ts";

/** The dots that say something goes on; what it is stands beside them in words. */
export const Dots = () => (
	<span className="typing" aria-hidden="true">
		<i />
		<i />
		<i />
	</span>
);

/** What a part has to say of its last press: why it was refused, or that nobody knows what became of it. */
export function PressNote({ el }: { el: Id }) {
	const { presses } = useSpace();
	const state = presses.of(el);
	if (state?.is === "refused")
		return (
			<p className="space-said" role="alert">
				{refusalText(state)}
			</p>
		);
	if (state?.is !== "lost") return null;
	return (
		<div className="space-doubt" role="status">
			<p>
				<b>{t("Not sure whether that went through.")}</b>{" "}
				{state.signedOut
					? t("The sign-in has ended. Reload the page to sign in again.")
					: t("Asking again never does it twice.")}
			</p>
			<button
				type="button"
				className="secondary"
				onClick={() => void presses.again(el)}
			>
				{t("Ask again")}
			</button>
			<button
				type="button"
				className="secondary"
				onClick={() => presses.letBe(el)}
			>
				{t("Let it be")}
			</button>
		</div>
	);
}
