import { describe, expect, it } from "vitest"
import { effectiveDamage, itemCostOf, recoilDamage, recoilFraction, typeMultiplier } from "../battle.svelte"
import moves from "../../../../static/data/moves.json"
import items from "../../../../static/data/items.json"

const move = (id: string) => (moves as { moves: { id: string, description: string[] }[] }).moves.find((m) => m.id === id)!.description
type ItemRow = { id: string, description: string | string[] }
const itemList: ItemRow[] = Array.isArray(items) ? items as ItemRow[] : (items as { items: ItemRow[] }).items
const item = (id: string) => itemList.find((i) => i.id === id)!

describe("battle maths", () => {
	it("type effectiveness: ×2 / ×½ / ×0, never ×4 or ×¼; halves round down", () => {
		expect([typeMultiplier(4), typeMultiplier(2), typeMultiplier(1), typeMultiplier(0.5), typeMultiplier(0.25), typeMultiplier(0)]).toEqual([2, 2, 1, 0.5, 0.5, 0])
		expect(effectiveDamage(7, 2)).toBe(14)
		expect(effectiveDamage(7, 0.5)).toBe(3)
		expect(effectiveDamage(7, 0)).toBe(0)
	})
	it("recoil comes from the move's text", () => {
		expect(recoilFraction(move("double-edge"))).toBe(0.25)
		expect(recoilFraction(move("head-smash"))).toBe(0.5)
		expect(recoilFraction(move("wood-hammer"))).toBe(0.25)
		expect(recoilFraction(move("wave-crash"))).toBe(0.5)
		expect(recoilFraction(move("steel-beam"))).toBe(0) // knockback, not damage
		expect(recoilFraction(move("tackle"))).toBe(0)
		expect(recoilDamage(15, 0.25)).toBe(3)
	})
	it("items are an action unless their text says otherwise", () => {
		expect(itemCostOf(item("potion").description)).toBe("action")
		expect(itemCostOf(item("fresh-water").description)).toBe("bonus")
		expect(itemCostOf(undefined)).toBe("action")
	})
})
