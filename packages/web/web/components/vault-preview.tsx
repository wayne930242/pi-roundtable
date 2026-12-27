import type { VaultView } from "../../src/vault/types.ts";
import { translate as t } from "../lib/messages.ts";
import { destination, lineCount, stateLabel } from "../lib/vault-note.ts";
import { Icon } from "./icons.tsx";

export function VaultPreview({
	title,
	vault,
	talk,
}: {
	title: string;
	vault: VaultView;
	talk?: boolean;
}) {
	return (
		<>
			<h3 className="vault-caption">
				<Icon name="lock" size={18} />
				{title || t("Vault note")}
			</h3>
			<p>
				{talk ? destination(vault.host) : (vault.host ?? destination(null))}
			</p>
			<p className="pocket-faint">
				{t("Vault · {count} characters", { count: vault.length })}
				{talk ? ` · ${lineCount(vault.lines)}` : null}
			</p>
			{vault.state !== "ready" && (
				<span
					className="pocket-unsent"
					data-state={vault.state === "revoked" ? undefined : "refused"}
				>
					{stateLabel(vault.state)}
				</span>
			)}
		</>
	);
}
