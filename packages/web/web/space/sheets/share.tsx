import { useState } from "react";
import type { SharePerson, SharesView } from "../../../src/api-types.ts";
import { initialsOf } from "../../components/host-picture.tsx";
import { Icon } from "../../components/icons.tsx";
import { Sheet } from "../../components/sheet.tsx";
import { translate as t } from "../../lib/messages.ts";
import { listed, share } from "../acts.ts";
import type { SpacesBook } from "../book.ts";
import type { OpenSpace } from "../open-space.ts";
import { useRead } from "./read.ts";
import { Unread } from "./unread.tsx";

/** Who sees a Space: giving it to someone, stopping that, and how it looks to him. */
export function ShareSheet({
	book,
	space,
	open,
	onClose,
	onLook,
}: {
	book: SpacesBook;
	space: OpenSpace;
	open: boolean;
	onClose(): void;
	/** Shows the Space as this person sees it. */
	onLook(name: string): void;
}) {
	const { answer, failed, again } = useRead<SharesView>(
		book,
		`spaces/${space.id}/shares`,
		open,
		`${space.view?.rev}`,
	);
	const grants = (answer?.people ?? []).filter(
		({ sees, resting }) => sees || resting,
	);
	const others = (answer?.people ?? []).filter(
		({ sees, resting }) => !sees && !resting,
	);
	const names = answer
		? grants.flatMap(({ name, sees }) => (sees ? [name] : []))
		: (space.view?.people ?? []);
	return (
		<Sheet
			open={open}
			title={
				names.length
					? t("You and {names} see it now", { names: listed(names) })
					: t("Only you see it now")
			}
			onClose={onClose}
		>
			{answer ? (
				<div className="space-sharing">
					{answer.people.length ? (
						<p className="space-small">
							{grants.length
								? t(
										"They have to sign in to see it. Once you stop it, they see nothing of it.",
									)
								: t("Choose who may see it, among those who sign in here.")}
						</p>
					) : (
						<p>{t("Nobody else can sign in here yet.")}</p>
					)}
					{grants.length ? (
						<ul>
							{grants.map((person) => (
								<li key={person.id}>
									<Initial name={person.name} />
									<span>
										{person.name}
										<small>
											{person.resting === "disabled"
												? t("Can't see it now: the account is disabled")
												: person.resting === "login"
													? t("Can't see it now: unable to sign in")
													: t("Sees it, and can add an entry")}
										</small>
									</span>
									{person.sees ? (
										<button
											type="button"
											className="icon-button"
											aria-label={t("As {name} sees it", { name: person.name })}
											onClick={() => {
												onClose();
												onLook(person.name);
											}}
										>
											<Icon name="eye" />
										</button>
									) : null}
									<button
										type="button"
										className="secondary"
										aria-label={t("Stop sharing with {name}", {
											name: person.name,
										})}
										onClick={() => {
											onClose();
											void share(book, space.id, person, false);
										}}
									>
										{t("Stop")}
									</button>
								</li>
							))}
						</ul>
					) : null}
					{others.length ? (
						<Others
							title={grants.length > 0}
							people={others}
							onGive={(person) => {
								onClose();
								void share(book, space.id, person, true);
							}}
						/>
					) : null}
				</div>
			) : (
				<Unread failed={failed} again={again} />
			)}
		</Sheet>
	);
}

/** Those he can share with. What the chosen one may do is said before he gives it. */
function Others({
	title,
	people,
	onGive,
}: {
	title: boolean;
	people: readonly SharePerson[];
	onGive(person: SharePerson): void;
}) {
	const [picked, setPicked] = useState<string>();
	const chosen = people.find(({ id }) => id === picked);
	return (
		<>
			{title ? <h3>{t("Someone else")}</h3> : null}
			<ul>
				{people.map(({ id, name }) => (
					<li key={id}>
						<button
							type="button"
							className="space-person"
							aria-pressed={id === picked}
							onClick={() => setPicked(id)}
						>
							<Initial name={name} />
							<span>{name}</span>
							{id === picked ? <Icon name="check" size={18} /> : null}
						</button>
					</li>
				))}
			</ul>
			{chosen ? (
				<div className="space-allow" role="status">
					<p>
						{t(
							"{name} sees every page and can add an entry, but cannot ask a knight, or change a schedule or this Space. Pages you add later are seen too.",
							{ name: chosen.name },
						)}
					</p>
					<button type="button" onClick={() => onGive(chosen)}>
						{t("Share with {name}", { name: chosen.name })}
					</button>
				</div>
			) : null}
		</>
	);
}

const Initial = ({ name }: { name: string }) => (
	<span className="space-initial" aria-hidden="true">
		{initialsOf(name)}
	</span>
);
