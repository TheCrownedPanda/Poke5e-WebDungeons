// Nightly database backup: a full pg_dump (custom format) of the local Supabase database into PokeApp/backups,
// keeping the newest 30. Run by the "Table Companion backup" Windows scheduled task (see SELF_HOSTING.md),
// or by hand: node scripts/companion/backup-db.mjs [backupDir]
// Restore with: node scripts/companion/restore-db.mjs <file.dump>
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const dir = path.resolve(process.argv[2] ?? path.join(root, "..", "backups"))
const container = process.env.SUPABASE_DB_CONTAINER ?? "supabase_db_poke5e"
const KEEP = Number(process.env.BACKUP_KEEP ?? 30)
fs.mkdirSync(dir, { recursive: true })

const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16)
const file = path.join(dir, `table-companion-${stamp}.dump`)
const dump = execFileSync("docker", ["exec", container, "pg_dump", "-U", "postgres", "-d", "postgres", "--format=custom", "--no-owner"], { maxBuffer: 1024 * 1024 * 1024 })
fs.writeFileSync(file, dump)

// sanity check: the archive lists our tables
const list = execFileSync("docker", ["exec", "-i", container, "pg_restore", "--list"], { input: dump, maxBuffer: 64 * 1024 * 1024 }).toString()
if (!/campaign_trainers/.test(list)) throw new Error("Backup looks incomplete (campaign tables missing).")

const old = fs.readdirSync(dir).filter((f) => /^table-companion-.*\.dump$/.test(f)).sort().reverse().slice(KEEP)
for (const f of old) fs.unlinkSync(path.join(dir, f))
console.log(`Saved ${file} (${(dump.length / 1024 / 1024).toFixed(1)} MB); removed ${old.length} old backup(s).`)
