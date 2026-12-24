import { config } from "zod";

/**
 * zod tries `new Function` when it builds an object schema. The page's policy refuses that and
 * reports it, so on a page zod is told first. The setting is for the whole process: a server
 * keeps its own. Whatever imports json-render or zod for a Space imports this file before them.
 */
if ("document" in globalThis) config({ jitless: true });
