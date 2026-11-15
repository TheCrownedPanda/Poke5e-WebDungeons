// Builds static/data/companion-items.json: the app's item catalog for bags, shops and loot.
// Owner decision (phase 1): Poke5e wins (names, prices, text); the Pokémon 5e Foundry module ADDS the items Poke5e
// lacks and provides the category folders + rarity the Tools module's shop and loot logic need.
// TMs come from Poke5e's tms.json. Images of added items are downloaded to static/assets/items-extra/ (local only).
// Usage: node scripts/companion/build-item-catalog.mjs   (needs scripts/foundry-import/out from extract-packs.mjs)
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"))
const poke = read("static/data/items.json").items
const tms = read("static/data/tms.json").tms
const moves = new Map(read("static/data/moves.json").moves.map((m) => [m.id, m]))
const pack = read("scripts/foundry-import/out/items_and_consumables.json")
const slug = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/['’.:]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
const strip = (h) => String(h ?? "").replace(/@UUID\[[^\]]+\]\{([^}]*)\}/g, "$1").replace(/<\/p>\s*<p>/g, "\n").replace(/<li>/g, "\n• ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim()
const ALIASES = { pokeball: "poke-ball" }

const folders = pack.folders.map((f) => ({ id: f._id, name: f.name, parent: f.folder ?? null }))
const byId = new Map(folders.map((f) => [f.id, f]))
const pokeById = new Map(poke.map((i) => [i.id, i]))
const pokeBySlug = new Map(poke.map((i) => [slug(i.name), i]))
const OUT_IMG = path.join(root, "static/assets/items-extra")
fs.mkdirSync(OUT_IMG, { recursive: true })

const catalog = []
const added = []
const used = new Set()
for (const it of pack.items) {
	if (it.type === "container") continue
	const folder = byId.get(it.folder)
	if (folder?.name === "TMs") continue // Poke5e TMs below
	const s = slug(it.name)
	const p = pokeById.get(ALIASES[s] ?? s) ?? pokeBySlug.get(s)
	const meta = { folder: it.folder ?? null, rarity: it.system?.rarity || "" }
	if (p) {
		if (used.has(p.id)) continue
		used.add(p.id)
		catalog.push({ ...p, ...meta, source: "poke5e" })
	} else {
		const id = ALIASES[s] ?? s
		if (used.has(id)) continue
		used.add(id)
		let sprite = null
		if (/^https?:/.test(it.img ?? "")) {
			const file = path.join(OUT_IMG, `${id}.png`)
			if (!fs.existsSync(file)) {
				try { const r = await fetch(it.img); if (r.ok) fs.writeFileSync(file, Buffer.from(await r.arrayBuffer())) } catch { /* keep going */ }
			}
			if (fs.existsSync(file)) sprite = `/assets/items-extra/${id}.png`
		}
		const entry = {
			id, name: it.name, type: slug(folder ? (byId.get(folder.parent)?.name ?? folder.name) : it.type).replace(/-/g, " "),
			cost: Number(it.system?.price?.value) || 0, description: strip(it.system?.description?.value).split("\n").filter(Boolean),
			media: sprite ? { sprite } : {}, ...meta, source: "pokemon5e-foundry",
		}
		catalog.push(entry)
		added.push(entry.name)
	}
}
// Poke5e items the compendium doesn't have keep their own type as a category.
for (const p of poke) if (!used.has(p.id)) { used.add(p.id); catalog.push({ ...p, folder: null, rarity: "", source: "poke5e" }) }
// The Tools module's custom shop items (shop-logic.js CUSTOM_ITEMS): in the Kanto marts but in neither data source.
const CUSTOM = { "Repel": [350, "A spray that keeps weak wild Pokémon away for a while."], "Super Repel": [500, "A stronger spray that keeps wild Pokémon away for longer."], "Max Repel": [700, "The strongest repellent spray; it keeps wild Pokémon away for a long time."], "Poké Doll": [1000, "A doll that can be used to distract a wild Pokémon so you can escape."], "Mail": [50, "Stationery a Pokémon can hold so a message can be carried and read later."] }
const gear = folders.find((x) => x.name === "Miscellaneous")?.id ?? null
for (const [name, [cost, text]] of Object.entries(CUSTOM)) if (!used.has(slug(name))) { used.add(slug(name)); catalog.push({ id: slug(name), name, type: "trainer gear", cost, description: [text], media: {}, folder: gear, rarity: "common", source: "pokemon5e-tools-custom" }) }
// TMs from Poke5e
const tmFolder = folders.find((f) => f.name === "TMs")?.id ?? "tms"
for (const t of tms) {
	const mv = moves.get(t.move)
	catalog.push({
		id: `tm-${String(t.id).padStart(2, "0")}`, name: `TM${String(t.id).padStart(2, "0")} ${mv?.name ?? t.move}`, type: "tm", cost: t.cost,
		description: [`Teaches the move ${mv?.name ?? t.move}.`], media: { sprite: `/assets/items/tm/${mv?.type ?? "normal"}.png` }, move: t.move,
		folder: tmFolder, rarity: "", source: "poke5e",
	})
}
fs.writeFileSync(path.join(root, "static/data/companion-items.json"), JSON.stringify({
	source: "Poke5e items.json + tms.json (win on conflicts) + Pokémon 5e Foundry module Items & Consumables (adds missing items, folders, rarity)",
	folders, items: catalog,
}))
console.log(`catalog ${catalog.length} items (${added.length} added from the Foundry module, ${tms.length} TMs); images in items-extra: ${fs.readdirSync(OUT_IMG).length}`)
