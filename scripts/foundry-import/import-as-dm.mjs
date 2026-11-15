// One-off/admin helper: runs import_foundry for a campaign as its DM, straight against the local Supabase database
// (same checked function the Console → Import screen calls, so the DM's change log records it).
// Usage: node scripts/foundry-import/import-as-dm.mjs <payload.json> "<campaign name>" <dm username>
import { execFileSync } from "node:child_process"
import fs from "node:fs"

const [payloadFile, campaignName, dmUsername] = process.argv.slice(2)
if (!payloadFile || !campaignName || !dmUsername) {
	console.error("Usage: node scripts/foundry-import/import-as-dm.mjs <payload.json> \"<campaign name>\" <dm username>")
	process.exit(1)
}
const psql = (sql) => execFileSync("docker", ["exec", "-i", "supabase_db_poke5e", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-tA"], { input: sql, encoding: "utf8" }).trim()
const q = (s) => `'${String(s).replace(/'/g, "''")}'`

const dm = psql(`select user_id from public.profiles where username = ${q(dmUsername)};`)
const camp = psql(`select id from public.campaigns where name = ${q(campaignName)};`)
if (!dm || !camp) throw new Error(`Not found: dm=${dm || "?"} campaign=${camp || "?"}`)
const payload = fs.readFileSync(payloadFile, "utf8")
const out = psql([
	"begin;",
	`select set_config('request.jwt.claims', ${q(JSON.stringify({ sub: dm, role: "authenticated" }))}, true);`,
	`select set_config('request.jwt.claim.sub', ${q(dm)}, true);`,
	`select public.import_foundry(${q(camp)}, ${q(payload)}::jsonb);`,
	"commit;",
].join("\n"))
console.log(out.split("\n").filter((l) => l.startsWith("{")).join("\n"))
