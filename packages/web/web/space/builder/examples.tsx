import { translate as t } from "../../lib/messages.ts";
import type { Talk } from "./talk.ts";

/** Two things one can ask for. A press puts it into an empty box, where he can still change it. */
export function Examples({ talk, onWords }: { talk: Talk; onWords(): void }) {
	if (talk.text) return null;
	return (
		<div className="space-examples">
			{[
				t("I want to record my blood pressure every day and see how it goes"),
				t("Plan what I read, and tick off each chapter"),
			].map((text) => (
				<button
					key={text}
					type="button"
					onClick={() => {
						talk.write(text);
						onWords();
					}}
				>
					{text}
				</button>
			))}
		</div>
	);
}
