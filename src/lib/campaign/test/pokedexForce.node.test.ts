import { describe, expect, it } from "vitest"
import { forceRegister, mergeDexes, statusOf } from "../tools/pokedex"

describe("DM Pokédex tools", () => {
	it("force-registers as seen or caught without downgrading", () => {
		const d = { seen: ["pidgey", "rattata"], caught: ["pidgey"] }
		const seen = forceRegister(d, ["pidgey", "zubat"], "seen")
		expect(statusOf(seen, "pidgey")).toBe("caught")
		expect(statusOf(seen, "zubat")).toBe("seen")
		const caught = forceRegister(d, ["rattata", "onix"], "caught")
		expect(statusOf(caught, "rattata")).toBe("caught")
		expect(statusOf(caught, "onix")).toBe("caught")
		expect(d.caught).toEqual(["pidgey"]) // input untouched
	})

	it("shares everything any player has seen or caught", () => {
		const m = mergeDexes([
			{ seen: ["pidgey"], caught: [] },
			{ seen: ["onix"], caught: ["onix", "eevee"], shiny: ["eevee"] },
		])
		expect(m.seen.sort()).toEqual(["eevee", "onix", "pidgey"])
		expect(m.caught.sort()).toEqual(["eevee", "onix"])
		expect(m.shiny).toEqual(["eevee"])
	})
})
