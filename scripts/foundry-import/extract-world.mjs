// Reads a Foundry VTT world folder directly from disk (no Foundry, no licence needed) and writes the same
// { users, folders, actors } export the in-Foundry macro produces (PokeApp/foundry-export-macro.js).
//
// Usage: node scripts/foundry-import/extract-world.mjs <path-to-world-folder> [out.json]
//   <world-folder> is the folder containing world.json and data/ (e.g. %LOCALAPPDATA%\FoundryVTT\Data\worlds\my-world)
//
// Supports both on-disk formats:
//   * Foundry v11+ : data/<collection>/ is a LevelDB database; embedded documents (an actor's items and effects) are
//                    stored as separate keys "!actors.items!<actorId>.<itemId>" and re-nested here.
//   * Foundry ≤ v10: data/<collection>.db is newline-delimited JSON with embedded documents already nested.
// The world folder is copied to a temp dir before opening, so the original is never locked or modified.
import { ClassicLevel } from "classic-level"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const worldDir = process.argv[2]
const outFile = process.argv[3] ?? path.join(path.dirname(path.resolve(worldDir ?? ".")), "foundry-export.json")
if (!worldDir || !fs.existsSync(path.join(worldDir, "world.json"))) {
	console.error("Give the path of a Foundry world folder (the one containing world.json).")
	process.exit(1)
}
const world = JSON.parse(fs.readFileSync(path.join(worldDir, "world.json"), "utf8"))

async function readLevel(dir) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fvtt-"))
	fs.cpSync(dir, tmp, { recursive: true })
	try { fs.rmSync(path.join(tmp, "LOCK")) } catch { /* none */ }
	// Copies made through tools with CRLF conversion break the CURRENT pointer file; repair it.
	const current = path.join(tmp, "CURRENT")
	if (fs.existsSync(current)) fs.writeFileSync(current, fs.readFileSync(current, "utf8").replace(/\r/g, ""))
	const db = new ClassicLevel(tmp, { valueEncoding: "json" })
	await db.open()
	const byCollection = {}
	for await (const [key, value] of db.iterator()) {
		const m = key.match(/^!([^!]+)!(.*)$/)
		if (!m) continue
		;(byCollection[m[1]] ??= []).push({ key: m[2], value })
	}
	await db.close()
	fs.rmSync(tmp, { recursive: true, force: true })
	return byCollection
}

function readNedb(file) {
	return fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter((d) => !d.$$deleted)
}

/** Loads a top-level collection with its embedded documents nested back in (items, effects). */
async function load(collection) {
	const levelDir = path.join(worldDir, "data", collection)
	const nedb = path.join(worldDir, "data", `${collection}.db`)
	if (fs.existsSync(levelDir) && fs.statSync(levelDir).isDirectory()) {
		const raw = await readLevel(levelDir)
		const docs = new Map((raw[collection] ?? []).map((r) => [r.value._id, r.value]))
		for (const [sub, rows] of Object.entries(raw)) {
			const [parent, field] = sub.split(".")
			if (parent !== collection || !field || sub.split(".").length !== 2) continue
			for (const r of rows) {
				const [parentId] = r.key.split(".")
				const doc = docs.get(parentId)
				if (!doc) continue
				// v11+ stores embedded ids as an array on the parent; replace it with the full documents.
				doc[field] = Array.isArray(doc[field]) ? doc[field].filter((x) => typeof x === "object") : []
				doc[field].push(r.value)
			}
		}
		// grand-children (e.g. actors.items.effects)
		for (const [sub, rows] of Object.entries(raw)) {
			const parts = sub.split(".")
			if (parts[0] !== collection || parts.length !== 3) continue
			for (const r of rows) {
				const [actorId, itemId] = r.key.split(".")
				const item = docs.get(actorId)?.[parts[1]]?.find?.((x) => x._id === itemId)
				if (!item) continue
				item[parts[2]] = Array.isArray(item[parts[2]]) ? item[parts[2]].filter((x) => typeof x === "object") : []
				item[parts[2]].push(r.value)
			}
		}
		for (const doc of docs.values()) for (const k of ["items", "effects"]) if (Array.isArray(doc[k])) doc[k] = doc[k].filter((x) => typeof x === "object")
		return [...docs.values()]
	}
	if (fs.existsSync(nedb)) return readNedb(nedb)
	return []
}

const users = await load("users")
const actors = await load("actors")
const folders = (await load("folders")).filter((f) => f.type === "Actor")
const OWNER = 3
const players = users.filter((u) => (u.role ?? 1) < 4) // 4 = GAMEMASTER
const ownersOf = (a) => players.filter((u) => (a.ownership?.[u._id] ?? a.permission?.[u._id] ?? a.ownership?.default ?? 0) >= OWNER).map((u) => u._id)

const owned = actors.filter((a) => ownersOf(a).length > 0)
const out = {
	exportedAt: new Date().toISOString(),
	source: "world-folder",
	world: { id: world.id ?? world.name, title: world.title, system: world.system, coreVersion: world.coreVersion ?? world.compatibility?.verified },
	users: players.map((u) => ({ id: u._id, name: u.name, character: u.character ?? null, role: u.role })),
	folders: folders.map((f) => ({ id: f._id, name: f.name, folder: f.folder ?? null })),
	actors: owned.map((a) => ({ ...a, ownedBy: ownersOf(a) })),
	unowned: actors.length - owned.length,
}
fs.writeFileSync(outFile, JSON.stringify(out, null, 2))
console.log(`World "${out.world.title}" (${world.system} ${world.systemVersion ?? ""}, Foundry ${out.world.coreVersion ?? "?"})`)
console.log(`Players: ${out.users.map((u) => u.name).join(", ") || "(none)"}`)
console.log(`Actors owned by players: ${owned.length} (of ${actors.length}); by type: ${JSON.stringify(owned.reduce((m, a) => (m[a.type] = (m[a.type] ?? 0) + 1, m), {}))}`)
console.log(`Wrote ${outFile}`)
