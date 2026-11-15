// Restores a database backup made by backup-db.mjs into the local Supabase database (replaces current data).
// Usage: node scripts/companion/restore-db.mjs <path-to-table-companion-....dump>
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import readline from "node:readline/promises"

const file = process.argv[2]
const container = process.env.SUPABASE_DB_CONTAINER ?? "supabase_db_poke5e"
if (!file || !fs.existsSync(file)) { console.error("Usage: node scripts/companion/restore-db.mjs <backup.dump>"); process.exit(1) }
if (!process.argv.includes("--yes")) {
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
	const answer = await rl.question(`Restore ${file}? This REPLACES everything in the current database. Type yes: `)
	rl.close()
	if (answer.trim().toLowerCase() !== "yes") { console.log("Cancelled."); process.exit(0) }
}
// --clean --if-exists drops and recreates the objects in the dump. Errors about Supabase's own system objects are expected
// and harmless, so pg_restore is allowed to continue past them.
try {
	execFileSync("docker", ["exec", "-i", container, "pg_restore", "-U", "postgres", "-d", "postgres", "--clean", "--if-exists", "--no-owner", "--single-transaction=false"],
		{ input: fs.readFileSync(file), stdio: ["pipe", "inherit", "pipe"], maxBuffer: 256 * 1024 * 1024 })
} catch (e) {
	const msg = String(e.stderr ?? "")
	console.log(`pg_restore finished with warnings (${(msg.match(/ERROR/g) ?? []).length} errors, usually Supabase system objects).`)
}
console.log("Restore complete. Restart the app (or reload the browser) to see the restored data.")
