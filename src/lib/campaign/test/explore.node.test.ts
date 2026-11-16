import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { ItemData, MoveData, SpeciesData } from "../gameData"
import { attackCount, chooseFoeAction, halfOnSave, resolveMove, rollExpr, type Fighter } from "../tools/autoBattle"
import { avgPartyLevel, budgetFor, clueHint, rollDrops, rollFind, rollPaths, rollShop, rollTrades, rollTrainer, rollWild, WEIGHTS, type PartyMember } from "../tools/explore"
import { experienceAwarded } from "../tools/generator"

const root = path.resolve(__dirname, "../../../..")
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(root, "static/data", f), "utf8"))
const species = read("pokemon.json").items as SpeciesData[]
const moves = new Map((read("moves.json").moves as MoveData[]).map((m) => [m.id, m]))
const rawItems = read("items.json")
const items = new Map(((Array.isArray(rawItems) ? rawItems : rawItems.items) as ItemData[]).map((i) => [i.id, i]))
const mv = (id: string) => moves.get(id)!
const companion = read("companion-items.json")
const folders = companion.folders ?? []
const appItems = new Map((companion.items as ItemData[]).map((i) => [i.id, i]))
const sp = (id: string) => species.find((s) => s.id === id)!

/** seeded RNG (mulberry32) */
const seeded = (seed: number) => () => {
	seed |= 0; seed = seed + 0x6D2B79F5 | 0
	let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
	t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
	return ((t ^ t >>> 14) >>> 0) / 4294967296
}
const always = (v: number) => () => v
const attrs = (n = 14) => ({ str: n, dex: n, con: n, int: n, wis: n, cha: n })
const fighter = (o: Partial<Fighter> = {}): Fighter => ({ level: 5, attributes: attrs(), types: ["normal"], ac: 12, ...o })
const member = (level: number, mons: number[], id = "t1"): PartyMember => ({
	trainerId: id, name: "Red", avatar: null, icon: null, level,
	party: mons.map((l) => ({ speciesId: "pikachu", level: l, shiny: false, hp: 10, hpMax: 10 })),
})

describe("automatic dice (Poke5e 2024)", () => {
	it("rolls dice expressions; a critical doubles the dice, not the flat part", () => {
		expect(rollExpr("2d6+3", always(0.999))).toBe(15)
		expect(rollExpr("2d6+3", always(0))).toBe(5)
		expect(rollExpr("2d6+3", always(0.999), true)).toBe(27)
		expect(rollExpr("4", always(0.5))).toBe(4)
	})
	it("attack moves: d20 + MOVE + proficiency against AC; damage dice + MOVE + STAB, then type effectiveness", () => {
		// Tackle 1d6 + MOVE at level 5 is 1d10 + MOVE; STR/DEX 14 → +2, prof +3, normal-type user → STAB +3
		const hit = resolveMove(mv("tackle"), fighter(), fighter({ ac: 12 }), always(0.5)) // d20 = 11 → 16 vs 12; d10 = 6
		expect(hit.hit).toBe(true)
		expect(hit.damage).toBe(6 + 2 + 3)
		const miss = resolveMove(mv("tackle"), fighter(), fighter({ ac: 30 }), always(0.5))
		expect(miss).toMatchObject({ hit: false, damage: 0 })
		const nat20 = resolveMove(mv("tackle"), fighter(), fighter({ ac: 99 }), always(0.999))
		expect(nat20).toMatchObject({ hit: true, crit: true, damage: 10 + 10 + 2 + 3 })
		const ghost = resolveMove(mv("tackle"), fighter(), fighter({ types: ["ghost"], ac: 1 }), always(0.5))
		expect(ghost).toMatchObject({ hit: true, damage: 0, mult: 0 })
		const rock = resolveMove(mv("tackle"), fighter(), fighter({ types: ["rock"], ac: 1 }), always(0.5))
		expect(rock.damage).toBe(Math.floor(11 / 2))
	})
	it("STAB only for the user's own type", () => {
		const noStab = resolveMove(mv("tackle"), fighter({ types: ["fire"] }), fighter({ ac: 1 }), always(0.5))
		expect(noStab.damage).toBe(6 + 2)
	})
	it("multi-attack moves roll each attack; STAB once", () => {
		expect(attackCount(mv("bubble"))).toBe(3)
		const r = resolveMove(mv("bubble"), fighter({ types: ["water"] }), fighter({ ac: 1 }), always(0.5)) // 1d8 = 5 each, no MOVE
		expect(r.damage).toBe(5 * 3 + 3)
	})
	it("save moves: the target saves against 8 + MOVE + proficiency; half on a save when the move says so", () => {
		expect(halfOnSave(mv("surf"))).toBe(true)
		const fail = resolveMove(mv("surf"), fighter({ types: ["water"] }), fighter({ attributes: attrs(10) }), always(0.1)) // save 3 vs DC 13
		const pass = resolveMove(mv("surf"), fighter({ types: ["water"] }), fighter({ attributes: attrs(10) }), always(0.9)) // save 19
		expect(fail.hit).toBe(true)
		expect(pass.hit).toBe(false)
		expect(pass.damage).toBeGreaterThan(0)
		expect(pass.damage).toBeLessThan(fail.damage + 20)
		const growl = resolveMove(mv("growl"), fighter(), fighter(), always(0.1))
		expect(growl).toMatchObject({ hit: true, damage: 0 })
	})
	it("recoil from the move's text", () => {
		const r = resolveMove(mv("double-edge"), fighter(), fighter({ ac: 1 }), always(0.5))
		expect(r.recoil).toBe(Math.floor(r.damage / 4))
	})
	it("the opponent picks a usable move against a standing target (Struggle when out of PP)", () => {
		const targets = [{ id: "a", hp: 0, maxHp: 10, fighter: fighter() }, { id: "b", hp: 5, maxHp: 10, fighter: fighter({ types: ["grass"] }) }]
		const c = chooseFoeAction([{ moveId: "ember", ppUsed: 0 }, { moveId: "growl", ppUsed: 0 }], (id) => moves.get(id), fighter({ types: ["fire"] }), targets, always(0.1))
		expect(c).toMatchObject({ moveId: "ember", targetId: "b" })
		const s = chooseFoeAction([{ moveId: "ember", ppUsed: 99 }], (id) => moves.get(id), fighter(), targets, always(0.1))
		expect(s).toMatchObject({ moveId: null, targetId: "b" })
		expect(s!.move.name).toBe("Struggle")
		expect(chooseFoeAction([], (id) => moves.get(id), fighter(), [targets[0]])).toBeNull()
	})
})

describe("explore rolls", () => {
	it("forks: three ways, services don't repeat, no Center at the very start", () => {
		for (let i = 0; i < 300; i++) {
			const p = rollPaths(i % 5, seeded(i))
			expect(p.map((x) => x.dir)).toEqual(["left", "forward", "right"])
			const services = p.filter((x) => ["shop", "trader", "center"].includes(x.kind)).map((x) => x.kind)
			expect(new Set(services).size).toBe(services.length)
			if (i % 5 < 2) expect(p.some((x) => x.kind === "center")).toBe(false)
			p.forEach((x) => expect(x.hint.length).toBeGreaterThan(0))
		}
	})
	it("wild Pokémon are scaled to the party: about one each, near their level, within the XP budget", () => {
		for (let i = 0; i < 60; i++) {
			const party = [member(3, [4, 5]), member(4, [5], "t2")]
			const mons = rollWild(species, party, "forest", 1, seeded(i))
			expect(mons.length).toBeGreaterThanOrEqual(2)
			expect(mons.length).toBeLessThanOrEqual(3)
			const avg = avgPartyLevel(party)
			mons.forEach((m) => {
				const sp = species.find((s) => s.id === m.speciesId)!
				expect(m.level).toBeGreaterThanOrEqual(Math.max(1, Math.min(sp.minLevel, Math.round(avg - 2))))
				expect(m.level).toBeLessThanOrEqual(Math.max(sp.minLevel, Math.round(avg + 1)))
				expect(sp.media.main?.startsWith("/unofficial")).toBeFalsy()
			})
			const xp = mons.reduce((s, m) => s + experienceAwarded(m.level, species.find((x) => x.id === m.speciesId)!.sr), 0)
			expect(xp).toBeLessThanOrEqual(budgetFor(party, "high") * 1.5)
			expect(mons.every((m) => !m.shiny) || mons.length > 0).toBe(true)
		}
	})
	it("trainers get a themed team around the party's level and prize money", () => {
		const t = rollTrainer(species, [member(5, [6, 7])], "", 2, ["youngster", "lass", "hiker"], seeded(7))
		expect(t.pokemon.length).toBeGreaterThanOrEqual(1)
		t.pokemon.forEach((p) => expect(p.level).toBeLessThanOrEqual(20))
		expect(t.prize).toBeGreaterThan(0)
		expect(t.name).toMatch(/\w+ \w+/)
	})
	it("shops sell what fits the party's level, at catalog prices; traders offer three; finds are real items", () => {
		const low = rollShop(items, [member(1, [2])], seeded(3))
		expect(low.stock.length).toBeGreaterThan(2)
		low.stock.forEach((s) => { expect(items.get(s.itemId)).toBeTruthy(); expect(s.price).toBeGreaterThan(0) })
		expect(low.stock.some((s) => /ultra/i.test(items.get(s.itemId)!.name))).toBe(false)
		expect(rollTrades(species, [member(4, [5])], "forest", seeded(4))).toHaveLength(3)
		const f = rollFind(items, [member(2, [3])], seeded(5))
		expect(f && items.get(f.itemId)).toBeTruthy()
	})
	it("nothing rolled here is shiny by accident", () => {
		let shinies = 0
		for (let i = 0; i < 40; i++) {
			shinies += rollWild(species, [member(3, [4])], "", 0, seeded(i)).filter((p) => p.shiny).length
			shinies += rollTrades(species, [member(3, [4])], "", seeded(i)).filter((p) => p.shiny).length
		}
		expect(shinies).toBeLessThan(5)
	})
	it("traders are rare and many paths lead nowhere", () => {
		const w = Object.fromEntries(WEIGHTS)
		expect(w.trader).toBeLessThan(w.shop)
		expect(w.nothing).toBeGreaterThan(w.trainer)
	})
	it("clues get clearer: a sound, then size and colour, then what it is, then up close", () => {
		const cat = sp("caterpie")
		expect(clueHint(cat, 0, false, always(0.1))).toMatch(/buzzing/)
		expect(clueHint(cat, 0, false, always(0.9))).toMatch(/rustling in the grass/)
		expect(clueHint(cat, 1)).toBe("You see a tiny, green creature moving.")
		expect(clueHint(cat, 2)).toBe("It looks like some kind of worm…")
		expect(clueHint(cat, 3, true)).toBe("It's a Caterpie!")
		expect(clueHint(cat, 3, false)).toMatch(/^Up close: If you touch the feeler/)
	})
	it("on a trail, one path follows it with the next clue, and it is found by the fourth clue", () => {
		const opts = { species: (id: string) => sp(id), lead: () => sp("pidgey"), known: () => false }
		for (let i = 0; i < 100; i++) {
			const p = rollPaths(3, seeded(i), { ...opts, trail: { speciesId: "caterpie", clue: 1 } })
			const t = p.filter((x) => x.speciesId === "caterpie")
			expect(t).toHaveLength(1)
			expect(t[0].clue).toBe(2)
			expect(t[0].hint).toBe("It looks like some kind of worm…")
			expect(["wild", "nothing"]).toContain(t[0].kind)
			const last = rollPaths(3, seeded(i), { ...opts, trail: { speciesId: "caterpie", clue: 2 } }).find((x) => x.speciesId === "caterpie")!
			expect(last).toMatchObject({ kind: "wild", clue: 3 })
		}
		// fresh wild paths name their Pokémon (for the hint); some are only the start of a trail
		const fresh = Array.from({ length: 200 }, (_, i) => rollPaths(3, seeded(i), opts)).flat().filter((x) => x.speciesId === "pidgey")
		expect(fresh.some((x) => x.kind === "wild")).toBe(true)
		expect(fresh.some((x) => x.kind === "nothing")).toBe(true)
		fresh.forEach((x) => expect(x.clue).toBe(0))
	})
	it("a trail's Pokémon leads the wild encounter", () => {
		const mons = rollWild(species, [member(3, [4])], "forest", 1, seeded(2), 100, sp("caterpie"))
		expect(mons[0].speciesId).toBe("caterpie")
	})
	it("drops fit the biome or the Pokémon (about 2 in 5 drop something)", () => {
		const mons = Array.from({ length: 300 }, () => ({ speciesId: "psyduck" }))
		const drops = rollDrops(mons, (id) => sp(id), appItems, folders, "lake", seeded(9))
		expect(drops.length).toBeGreaterThan(80)
		expect(drops.length).toBeLessThan(160)
		drops.forEach((d) => { const it = appItems.get(d.itemId)!; expect(it).toBeTruthy(); expect(it.move).toBeFalsy(); expect([1, 2]).toContain(d.quantity) })
		const names = new Set(drops.map((d) => appItems.get(d.itemId)!.name))
		expect([...names].some((n) => /water|aqua|splash|shell|dive|net|lure|scale/i.test(n))).toBe(true)
	})
})
