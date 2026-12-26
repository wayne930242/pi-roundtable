import type { BuildSource } from "../../../src/api-types.ts";
import { PageCharacter } from "../../components/character.tsx";
import { useCharacters } from "../../lib/characters.ts";
import { translate as t } from "../../lib/messages.ts";

export function Face({ from, size }: { from: BuildSource; size: number }) {
	const characters = useCharacters();
	return (
		<PageCharacter
			spec={characters[from.agent]}
			name={from.agent}
			size={size}
			live={false}
		/>
	);
}

export const requested = ({ name }: BuildSource) =>
	t("Requested by {knight}", { knight: name });
