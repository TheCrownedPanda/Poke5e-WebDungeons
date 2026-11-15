// Mirrors Poke5e's species and evolution data (static/data) into the database tables the server-side rules use.
// Idempotent: run after `supabase start`, after a data update, or on a fresh self-hosted install.
// Usage: node scripts/companion/sync-reference-data.mjs   (env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY; defaults to local dev)
import fs from "node:fs"
import { createClient } from "@supabase/supabase-js"

const url = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321"
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
	?? "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU"
const db = createClient(url, key, { auth: { persistSession: false } })
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../../static/data/${f}`, import.meta.url), "utf8"))

const species = read("pokemon.json").items.map((s) => ({
	id: s.id, name: s.name, type: s.type, sr: s.sr, min_level: s.minLevel,
	hit_die: Number(String(s.hitDice).replace(/^\d*d/, "")), ac: s.ac,
	attributes: s.attributes, abilities: s.abilities, moves: s.moves,
}))
// Some evolutions are listed more than once with alternative conditions (e.g. Basculegion): keep each distinct
// path under a numbered id, drop exact repeats.
const seen = new Map()
const evolutions = []
for (const e of read("evolution.json").items) {
	const signature = JSON.stringify([e.conditions, e.effects])
	const paths = seen.get(e.id) ?? []
	if (paths.includes(signature)) continue
	paths.push(signature)
	seen.set(e.id, paths)
	evolutions.push({
		id: paths.length === 1 ? e.id : `${e.id}-${paths.length}`, from_species: e.from, to_species: e.to, conditions: e.conditions,
		asi: e.effects.find((x) => x.type === "asi")?.value ?? 0,
	})
}

for (const [table, rows] of [["game_species", species], ["game_evolutions", evolutions]]) {
	for (let i = 0; i < rows.length; i += 500) {
		const { error } = await db.from(table).upsert(rows.slice(i, i + 500))
		if (error) throw new Error(`${table}: ${error.message}`)
	}
	console.log(`${table}: ${rows.length} rows`)
}
