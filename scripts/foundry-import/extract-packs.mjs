// Extracts the MissingGlitch pokemon5e Foundry module's LevelDB compendium packs to JSON.
// Usage: node scripts/foundry-import/extract-packs.mjs <path-to-pokemon5e-foundry-module> [outDir]
// Re-run whenever the module updates. Packs are copied to a temp dir first so the source is never locked/modified.
import { ClassicLevel } from "classic-level"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const moduleDir = process.argv[2]
const outDir = process.argv[3] ?? "scripts/foundry-import/out"
if (!moduleDir) { console.error("module path required"); process.exit(1) }
const manifest = JSON.parse(fs.readFileSync(path.join(moduleDir, "module.json"), "utf8"))
fs.mkdirSync(outDir, { recursive: true })

for (const pack of manifest.packs) {
	const src = path.join(moduleDir, pack.path)
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `pack-${pack.name}-`))
	fs.cpSync(src, tmp, { recursive: true })
	try { fs.rmSync(path.join(tmp, "LOCK")) } catch { /* none */ }
	const db = new ClassicLevel(tmp, { valueEncoding: "json" })
	await db.open()
	const byCollection = {}
	for await (const [key, value] of db.iterator()) {
		const [, collection] = key.match(/^!([^!]+)!/) ?? [null, "unknown"]
		;(byCollection[collection] ??= []).push(value)
	}
	await db.close()
	fs.rmSync(tmp, { recursive: true, force: true })
	const summary = Object.fromEntries(Object.entries(byCollection).map(([k, v]) => [k, v.length]))
	fs.writeFileSync(path.join(outDir, `${pack.name}.json`), JSON.stringify({ pack: pack.name, type: pack.type, ...byCollection }, null, "\t"))
	console.log(pack.name, pack.type, summary)
}
