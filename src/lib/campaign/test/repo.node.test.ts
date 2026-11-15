import { describe, expect, test } from "vitest"
import { rowsToTrainer, rowToPokemon, pokemonToRow, type PokemonRow, type TrainerRow } from "../repo"

const trainer: TrainerRow = {
	id: "t1", campaign_id: "c1", owner_id: "u1", name: "Ash", level: 3, exp: 900, money: 1200, sheet: {},
	pokedex: { seen: ["pikachu", "pidgey"], caught: ["pikachu"] }, hp_current: null, notes: "", box_names: ["Box 1", "Fire"], source_ref: null,
}
const mon = (id: string, location: PokemonRow["location"], box: number, slot: number): PokemonRow => ({
	id, campaign_id: "c1", trainer_id: "t1", species_id: "pikachu", level: 5, exp: 0, hp_max: 30, hp_current: 12,
	attributes: { str: 9, dex: 15, con: 10, int: 6, wis: 10, cha: 12 }, nature: "Calm", ability_id: "static", shiny: false,
	nickname: null, moves: [{ moveId: "thunder-shock", ppUsed: 1 }], held_item_id: null, status: [], location, box, slot, source_ref: null,
})

describe("row mapping", () => {
	test("party by slot, boxes by index then slot, names kept, extra boxes created", () => {
		const t = rowsToTrainer(trainer, [mon("c", "party", 0, 1), mon("a", "party", 0, 0), mon("x", "box", 1, 1), mon("w", "box", 1, 0), mon("z", "box", 2, 0)], [{ trainer_id: "t1", item_id: "potion", quantity: 2 }])
		expect(t.party).toEqual(["a", "c"])
		expect(t.boxes.map((b) => b.name)).toEqual(["Box 1", "Fire", "Box 3"])
		expect(t.boxes[1].pokemon).toEqual(["w", "x"])
		expect(t.inventory).toEqual([{ itemId: "potion", quantity: 2 }])
		expect(t.pokedex.caught).toEqual(["pikachu"])
	})
	test("pokemon round-trips", () => {
		const p = rowToPokemon(mon("a", "party", 0, 0))
		expect(p.hp).toEqual({ current: 12, max: 30 })
		const back = pokemonToRow(p, "c1", "t1")
		expect(back.species_id).toBe("pikachu")
		expect(back.moves).toEqual([{ moveId: "thunder-shock", ppUsed: 1 }])
	})
})
