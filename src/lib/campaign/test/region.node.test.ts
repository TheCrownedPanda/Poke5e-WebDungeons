import { describe, expect, it } from "vitest"
import { generateRegion, reachable, REGION_SIZES, tileAt, zoneAt } from "../region/region"
import biomes from "../../../../static/data/biomes.json"

const biomeIds = new Set((biomes as { items: { id: string }[] }).items.map((b) => b.id))

describe("region generator", () => {
	it("is deterministic for a seed and different for another", () => {
		const a = generateRegion({ seed: "alpha" }), b = generateRegion({ seed: "alpha" }), c = generateRegion({ seed: "beta" })
		expect(a.tiles).toBe(b.tiles)
		expect(a.towns.map((t) => t.name)).toEqual(b.towns.map((t) => t.name))
		expect(c.tiles).not.toBe(a.tiles)
	})

	for (const size of ["compact", "full"] as const) {
		it(`${size}: every town is reachable on foot from the home town, with the right buildings`, () => {
			for (const seed of ["one", "two", "three", "four", "five", "six"]) {
				const r = generateRegion({ seed, size })
				const spec = REGION_SIZES[size]
				expect(r.tiles).toHaveLength(spec.width * spec.height)
				expect(r.towns).toHaveLength(spec.towns)
				expect(r.routes).toHaveLength(spec.towns - 1)
				const home = r.towns[0]
				const seen = reachable(r, home.x, home.y + home.h - 1)
				for (const t of r.towns) {
					// some paved tile of each town is reachable
					let ok = false
					for (let y = t.y; y < t.y + t.h && !ok; y++) for (let x = t.x; x < t.x + t.w && !ok; x++) ok = tileAt(r, x, y) === "R" && !!seen[y * r.width + x]
					expect(ok, `${seed}: ${t.name} reachable`).toBe(true)
					const tiles = r.tiles.slice(0) // buildings inside the town rectangle
					const inTown = (code: string) => { for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) if (tiles[y * r.width + x] === code) return true; return false }
					expect(inTown("N"), `${t.name} has a Pokémon Center`).toBe(true)
					expect(inTown("Y")).toBe(t.gym)
					expect(inTown("L")).toBe(t.league)
				}
				expect(r.towns[0].gym).toBe(false)
				expect(r.towns.filter((t) => t.league)).toHaveLength(size === "full" ? 1 : 0)
				// encounter zones: known biomes, levels rising along the way
				for (const route of r.routes) expect(biomeIds.has(route.biome), route.biome).toBe(true)
				const mins = r.routes.map((x) => x.minLevel)
				expect([...mins].sort((p, q) => p - q)).toEqual(mins)
				expect(new Set(r.towns.map((t) => t.name)).size).toBe(r.towns.length)
			}
		})
	}

	it("finds the zone (town or route) for a tile", () => {
		const r = generateRegion({ seed: "zones" })
		const t = r.towns[2]
		expect(zoneAt(r, t.x + 1, t.y + 1)).toMatchObject({ kind: "town", town: { id: t.id } })
		const [x, y] = r.routes[1].path[Math.floor(r.routes[1].path.length / 2)]
		const z = zoneAt(r, x, y)
		expect(z?.kind).toBe("route")
	})
})
