import { type FormEvent, useState } from "react";
import { LIMITS } from "../../../src/space/limits.ts";
import { TextField } from "../../components/fields.tsx";
import { Sheet } from "../../components/sheet.tsx";
import { translate as t } from "../../lib/messages.ts";
import { rename } from "../acts.ts";
import type { SpacesBook } from "../book.ts";

/** Another name for a Space. */
export function RenameSheet({
	book,
	space,
	open,
	onClose,
}: {
	book: SpacesBook;
	space: { id: string; name: string };
	open: boolean;
	onClose(): void;
}) {
	return (
		<Sheet open={open} title={t("Rename")} onClose={onClose} holdsWords>
			<Form
				before={space.name}
				onSave={(name) => {
					onClose();
					if (name !== space.name) void rename(book, space, name);
				}}
			/>
		</Sheet>
	);
}

function Form({
	before,
	onSave,
}: {
	before: string;
	onSave(name: string): void;
}) {
	const [name, setName] = useState(before);
	const kept = name.trim();
	const long = [...kept].length > LIMITS.name;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (kept && !long) onSave(kept);
	};
	return (
		<form className="space-rename" noValidate onSubmit={submit}>
			<label>
				{t("What the Space is called")}
				<TextField
					name="space-name"
					value={name}
					autoComplete="off"
					aria-invalid={long || undefined}
					onChange={(event) => setName(event.currentTarget.value)}
				/>
			</label>
			{long ? (
				<p className="space-said" role="alert">
					{t("A name has at most {count} characters.", { count: LIMITS.name })}
				</p>
			) : null}
			<button type="submit" disabled={!kept || long}>
				{t("Save the name")}
			</button>
		</form>
	);
}
