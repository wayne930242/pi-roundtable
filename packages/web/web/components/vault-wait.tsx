import { translate as t } from "../lib/messages.ts";
import { useVault } from "../lib/vault-live.ts";
import { Icon } from "./icons.tsx";

export function VaultWait({ task }: { task?: string }) {
	const desk = useVault();
	const card = desk?.waiting.find(
		({ use }) => !task || (use.work.kind === "task" && use.work.id === task),
	);
	if (!desk || !card) return null;
	return (
		<button
			type="button"
			className="vault-wait"
			onClick={() => desk.jump(card.use.id)}
		>
			<Icon name="lock" size={18} />
			{t("Waiting for your approval to use Vault")}
			<Icon name="chevron" size={18} />
		</button>
	);
}
