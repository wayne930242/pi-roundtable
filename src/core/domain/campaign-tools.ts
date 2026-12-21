import type {
	ManagedCall,
	ManagedSource,
} from "../plugin-api/managed-approvals.ts";
import type { SessionTool } from "./sessions.ts";

export const campaignRevision = { active: 0, idle: 1, item: 2 } as const;

/** Private link between a ledger's approval source and its turn-only extensions.
 * A host and a plugin may load separate copies. No grant or lease crosses here. */
interface CampaignTools {
	sources: WeakMap<ManagedSource, object>;
	tools: WeakMap<
		SessionTool,
		{
			ledger: object;
			name: string;
			snapshot: SessionTool["snapshot"];
			active(call: ManagedCall): boolean;
		}
	>;
}
const key = Symbol.for("pi-roundtable.campaign-tools.v1");
const realm: typeof globalThis & { [key]?: CampaignTools } = globalThis;
export const campaignTools: CampaignTools = realm[key] ?? {
	sources: new WeakMap(),
	tools: new WeakMap(),
};
if (!realm[key]) Object.defineProperty(realm, key, { value: campaignTools });
