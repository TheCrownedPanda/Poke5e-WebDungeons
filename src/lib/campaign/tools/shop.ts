/**
 * Shop helpers. Ported from TheCrownedPanda/Pokemon5e-Tools-Module scripts/shop-logic.js
 * (ISC License, Copyright (c) 2026 TheCrownedPanda). Presets are the Poké Marts of Kanto and the Celadon Dept. Store.
 * Prices come from the item catalog (Poke5e price first, else the Pokémon 5e compendium) and can be edited per row.
 * The module's five custom items (Repel, Super Repel, Max Repel, Poké Doll, Mail) are real catalog items here.
 * Money is Pokédollars (₽), which the Foundry module stores as gp.
 */
import type { ItemData } from "../gameData"
import { normalize } from "./loot"

export type PresetEntry = string | { tm: string }
export const SHOP_PRESETS: { id: string, name: string, items: PresetEntry[] }[] = [
	{ id: "viridian", name: "Viridian City Poké Mart", items: ["Pokéball", "Potion", "Antidote", "Paralyze Heal"] },
	{ id: "pewter", name: "Pewter City Poké Mart", items: ["Pokéball", "Potion", "Escape Rope", "Antidote", "Burn Heal", "Awakening"] },
	{ id: "cerulean", name: "Cerulean City Poké Mart", items: ["Pokéball", "Potion", "Repel", "Antidote", "Burn Heal", "Awakening", "Paralyze Heal"] },
	{ id: "vermilion", name: "Vermilion City Poké Mart", items: ["Pokéball", "Super Potion", "Potion", "Repel", "Awakening", "Paralyze Heal", "Revive"] },
	{ id: "lavender", name: "Lavender Town Poké Mart", items: ["Great Ball", "Super Potion", "Potion", "Revive", "Escape Rope", "Super Repel", "Antidote", "Paralyze Heal"] },
	{ id: "celadon-counter", name: "Celadon City Poké Mart (general counter)", items: ["Pokéball", "Great Ball", "Potion", "Super Potion", "Antidote", "Burn Heal", "Ice Heal", "Awakening", "Paralyze Heal", "Escape Rope", "Repel", "Revive"] },
	{ id: "fuchsia", name: "Fuchsia City Poké Mart", items: ["Ultra Ball", "Great Ball", "Super Potion", "Potion", "Revive", "Full Heal", "Max Repel"] },
	{ id: "cinnabar", name: "Cinnabar Island Poké Mart", items: ["Ultra Ball", "Great Ball", "Hyper Potion", "Max Potion", "Revive", "Full Heal", "Max Repel"] },
	{ id: "celadon-2f", name: "Celadon Dept. Store: 2F Trainers' Market", items: ["Great Ball", "Super Potion", "Revive", "Antidote", "Paralyze Heal", "Repel", "Super Repel", { tm: "Ice Beam" }, { tm: "Rock Slide" }] },
	{ id: "celadon-3f", name: "Celadon Dept. Store: 3F Battle Items", items: ["X Speed", "X Special Attack", "X Attack", "X Defense"] },
	{ id: "celadon-4f", name: "Celadon Dept. Store: 4F Wise Man Gifts", items: ["Fire Stone", "Water Stone", "Thunder Stone", "Leaf Stone", "Poké Doll", "Mail"] },
	{ id: "celadon-5f", name: "Celadon Dept. Store: 5F Drugstore", items: ["HP Up", "Protein", "Iron", "Carbos", "Calcium"] },
	{ id: "celadon-roof", name: "Celadon Dept. Store: Rooftop Vending Machines", items: ["Fresh Water", "Soda Pop", "Lemonade"] },
]

/** Not a Kanto shop: a random general store and an empty one to fill in yourself. */
export const SPECIAL_PRESETS = [
	{ id: "random", name: "Random Poké Mart" },
	{ id: "custom", name: "Custom shop (start empty)" },
]

const ALIASES: Record<string, string> = { "poke ball": "Pokéball", "pokeball": "Pokéball", "poké ball": "Pokéball", "psn heal": "Antidote", "paralyz heal": "Paralyze Heal", "parlyz heal": "Paralyze Heal", "x special": "X Special Attack", "x defend": "X Defense" }

export type ShopRow = { id: string, name: string, img?: string, type: string, rarity: string, base: number, priceOverride: number | null, qty: number, category: string }
export type ItemLookup = { byName: Map<string, ItemData>, byTm: Map<string, ItemData> }

/** Lookups over the catalog: by normalized name, and TMs by the move they teach. */
export function buildItemLookup(items: ItemData[], moveName: (id: string) => string = (id) => id): ItemLookup {
	const byName = new Map<string, ItemData>()
	const byTm = new Map<string, ItemData>()
	for (const item of items) {
		const key = normalize(item.name)
		if (!byName.has(key)) byName.set(key, item)
		if (item.move && !byTm.has(normalize(moveName(item.move)))) byTm.set(normalize(moveName(item.move)), item)
	}
	return { byName, byTm }
}

export function rowFromItem(item: ItemData, category = ""): ShopRow {
	return { id: item.id, name: item.name, img: item.media?.sprite, type: item.type, rarity: item.rarity ?? "", base: Number(item.cost) || 0, priceOverride: null, qty: 0, category }
}

/** Resolves a preset's item list. Names that aren't in the catalog are listed in `missing`. */
export function resolvePreset(preset: { items: PresetEntry[] }, lookup: ItemLookup): { rows: ShopRow[], missing: string[] } {
	const rows: ShopRow[] = []
	const missing: string[] = []
	const seen = new Set<string>()
	const push = (row: ShopRow) => { if (!seen.has(row.id)) { seen.add(row.id); rows.push(row) } }
	for (const entry of preset.items) {
		if (typeof entry === "object") {
			const item = lookup.byTm.get(normalize(entry.tm))
			if (item) push(rowFromItem(item, "TMs"))
			else missing.push(`TM: ${entry.tm}`)
			continue
		}
		const name = ALIASES[entry.toLowerCase()] ?? entry
		const item = lookup.byName.get(normalize(name))
		if (item) push(rowFromItem(item))
		else missing.push(entry)
	}
	return { rows, missing }
}

/** Price shown in the shop: the base price scaled by the shop's price adjustment (percent), unless edited by hand. */
export function effectivePrice(row: Pick<ShopRow, "priceOverride" | "base">, percent = 100): number {
	if (row.priceOverride != null) return row.priceOverride
	return Math.max(0, Math.round(row.base * percent / 100))
}

/** Total cost of everything in the cart (rows with a quantity above 0). */
export function cartTotal(rows: ShopRow[], percent = 100): number {
	return rows.reduce((sum, r) => sum + (r.qty > 0 ? effectivePrice(r, percent) * r.qty : 0), 0)
}

/** What is stored for a saved shop row: enough to rebuild it (prices are re-read from the catalog unless edited). */
export function serializeRow(row: ShopRow) {
	return { id: row.id, name: row.name, priceOverride: row.priceOverride ?? null }
}

/** Rebuilds a row from a saved one: by id, then by name. Null if it can't be found. */
export function rowFromSaved(saved: { id: string, name: string, priceOverride?: number | null }, lookup: ItemLookup, itemsById: Map<string, ItemData>): ShopRow | null {
	const item = itemsById.get(saved.id) ?? lookup.byName.get(normalize(saved.name))
	if (!item) return null
	const row = rowFromItem(item)
	row.priceOverride = saved.priceOverride ?? null
	return row
}

/** Adds rows from `incoming` that aren't already in `rows` (same id). Returns how many were added. */
export function mergeRows(rows: ShopRow[], incoming: ShopRow[]): number {
	const have = new Set(rows.map((r) => r.id))
	let added = 0
	for (const row of incoming) if (!have.has(row.id)) { rows.push(row); have.add(row.id); added++ }
	return added
}
