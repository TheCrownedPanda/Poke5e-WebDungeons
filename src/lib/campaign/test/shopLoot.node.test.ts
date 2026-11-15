import { describe, expect, test } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { ItemData, ItemFolder } from "../gameData"
import { buildCategories, defaultEnabled, normalize, rarityRank, rollLoot } from "../tools/loot"
import { buildItemLookup, cartTotal, effectivePrice, mergeRows, resolvePreset, SHOP_PRESETS } from "../tools/shop"

const root = path.resolve(__dirname, "../../../..")
const catalog = JSON.parse(fs.readFileSync(path.join(root, "static/data/companion-items.json"), "utf8")) as { items: ItemData[], folders: ItemFolder[] }
const moves = new Map((JSON.parse(fs.readFileSync(path.join(root, "static/data/moves.json"), "utf8")).moves as { id: string, name: string }[]).map((m) => [m.id, m.name]))
const lookup = buildItemLookup(catalog.items, (id) => moves.get(id) ?? id)
const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647

describe("shop (port of shop-logic.js)", () => {
	test("every Kanto mart and Celadon floor resolves completely (incl. TMs and the module's custom items)", () => {
		for (const p of SHOP_PRESETS) expect(resolvePreset(p, lookup).missing, p.id).toEqual([])
		const roof = resolvePreset(SHOP_PRESETS.find((p) => p.id === "celadon-2f")!, lookup).rows.map((r) => r.name)
		expect(roof).toEqual(expect.arrayContaining(["Great Ball", "Repel", "TM13 Ice Beam"]))
	})
	test("prices: adjustment %, hand edits win, cart total", () => {
		const [ball] = resolvePreset({ items: ["Pokéball"] }, lookup).rows
		expect(ball.base).toBeGreaterThan(0)
		expect(effectivePrice(ball, 50)).toBe(Math.round(ball.base / 2))
		expect(effectivePrice({ ...ball, priceOverride: 1 }, 50)).toBe(1)
		expect(cartTotal([{ ...ball, qty: 3 }], 100)).toBe(ball.base * 3)
	})
	test("merging another shop's stock skips duplicates", () => {
		const a = resolvePreset(SHOP_PRESETS[0], lookup).rows
		const added = mergeRows(a, resolvePreset(SHOP_PRESETS[1], lookup).rows)
		expect(added).toBe(3) // Pewter adds Escape Rope, Burn Heal and Awakening to Viridian's stock
	})
})

describe("loot (port of loot-logic.js)", () => {
	const cats = buildCategories(catalog.folders, catalog.items)
	test("categories come from the compendium folders; Medicine + Poké Balls on by default", () => {
		const groups = cats.groups.map((g) => normalize(g.name))
		expect(groups).toEqual(expect.arrayContaining(["medicine", "pokeballs", "berries", "battleitems"]))
		const on = defaultEnabled(cats.groups)
		for (const key of on) expect(["medicine", "pokeballs"]).toContain(normalize(cats.categoryMeta.get(key)!.group))
	})
	test("rolls the right count, never above the rarity cap, only from enabled categories, keeping locked rows", () => {
		const enabled = defaultEnabled(cats.groups)
		for (let seed = 1; seed < 20; seed++) {
			const first = rollLoot({ categories: cats, enabled, count: 6, maxRarity: "uncommon", random: seeded(seed) })
			expect(first).toHaveLength(6)
			first.forEach((r) => {
				expect(rarityRank(r.rarity)).toBeLessThanOrEqual(1)
				expect(["medicine", "pokeballs"]).toContain(normalize(r.group))
			})
			const locked = [{ ...first[0], locked: true }]
			const again = rollLoot({ categories: cats, enabled, count: 6, maxRarity: "uncommon", locked, random: seeded(seed + 100) })
			expect(again[0].id).toBe(first[0].id)
			expect(new Set(again.map((r) => r.id)).size).toBe(6)
		}
	})
})
