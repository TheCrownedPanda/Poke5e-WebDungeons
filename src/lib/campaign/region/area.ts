// Area maps (owner request 2026-11-16): every town and route of a region gets its own detailed, walkable tile map —
// the "local map" players explore, while the region map is the overview. Generated from the region (seed + zone), so
// they can be rebuilt any time. Original layouts only: streets, buildings, plazas and gardens for towns; a winding
// path through tall grass, trees, ponds and biome terrain for routes. Exits link towns and routes like a game's maps.
import { hashSeed, rng, type Region, type Route, type Tile, type Town, WALKABLE } from "./region"

export type AreaExit = {
	/** the exit tile on the map's edge (stepping onto it travels) */
	x: number, y: number,
	/** where it leads: a town or route id */
	to: string,
	/** where you arrive when you come IN through this exit */
	arrive: { x: number, y: number },
}
export type AreaMap = {
	zoneId: string, kind: "town" | "route", name: string,
	width: number, height: number, tiles: string,
	exits: AreaExit[], spawn: { x: number, y: number },
	/** wild Pokémon in tall grass / caves / swamp here */
	wild: boolean,
}

type Theme = { ground: Tile, tree: Tile, tall: Tile, accent: Tile }
type Edge = "n" | "s" | "e" | "w"

const THEMES: Record<string, Theme> = {
	grass: { ground: "G", tree: "F", tall: "T", accent: "O" },
	snow: { ground: "I", tree: "J", tall: "T", accent: "I" },
	desert: { ground: "D", tree: "X", tall: "T", accent: "D" },
	beach: { ground: "S", tree: "F", tall: "T", accent: "S" },
	swamp: { ground: "G", tree: "F", tall: "Q", accent: "Q" },
	cave: { ground: "K", tree: "M", tall: "K", accent: "K" },
	volcano: { ground: "D", tree: "M", tall: "T", accent: "V" },
}
function themeFor(biome: string): Theme {
	if (biome === "cave" || biome === "mountain") return THEMES.cave
	if (biome === "tundra" || biome === "glacier" || biome === "polar-sea") return THEMES.snow
	if (biome === "desert" || biome === "badland") return THEMES.desert
	if (biome === "beach" || biome === "ocean" || biome === "reef") return THEMES.beach
	if (biome === "swamp") return THEMES.swamp
	if (biome === "volcano") return THEMES.volcano
	return THEMES.grass
}
/** a town's look comes from the land under it on the region map */
function townTheme(r: Region, t: Town): Theme {
	let snow = 0, sand = 0
	for (let y = t.y - 3; y <= t.y + t.h + 3; y++) for (let x = t.x - 3; x <= t.x + t.w + 3; x++) {
		const c = r.tiles[y * r.width + x]
		if (c === "I" || c === "J") snow++
		if (c === "D" || c === "X") sand++
	}
	return snow > 12 ? THEMES.snow : sand > 12 ? THEMES.desert : THEMES.grass
}

class Grid {
	cells: Tile[]
	constructor(public w: number, public h: number, fill: Tile) { this.cells = new Array(w * h).fill(fill) }
	in(x: number, y: number) { return x >= 0 && y >= 0 && x < this.w && y < this.h }
	get(x: number, y: number) { return this.cells[y * this.w + x] }
	set(x: number, y: number, t: Tile) { if (this.in(x, y)) this.cells[y * this.w + x] = t }
	rect(x: number, y: number, w: number, h: number, t: Tile) { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.set(i, j, t) }
	free(x: number, y: number, w: number, h: number, ok: (t: Tile) => boolean) {
		for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (!this.in(i, j) || !ok(this.get(i, j))) return false
		return true
	}
	toString() { return this.cells.join("") }
}

const centreOf = (t: Town) => ({ x: t.x + t.w / 2, y: t.y + t.h / 2 })
const routeEnd = (r: Region, route: Route, townId: string) => {
	const t = r.towns.find((x) => x.id === townId)
	return t ? centreOf(t) : { x: route.path[0]?.[0] ?? 0, y: route.path[0]?.[1] ?? 0 }
}
const edgeToward = (from: { x: number, y: number }, to: { x: number, y: number }): Edge => {
	const dx = to.x - from.x, dy = to.y - from.y
	return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "e" : "w") : (dy > 0 ? "s" : "n")
}

// ---------------------------------------------------------------- towns
const TOWN_AREA: Record<string, { w: number, h: number }> = { village: { w: 30, h: 24 }, town: { w: 38, h: 30 }, city: { w: 50, h: 38 }, league: { w: 42, h: 34 } }

function townArea(r: Region, t: Town, rand: () => number): AreaMap {
	const kind = t.league ? "league" : t.kind ?? "town"
	const { w: W, h: H } = TOWN_AREA[kind]
	const th = townTheme(r, t)
	const g = new Grid(W, H, th.ground)
	// tree border (2 deep)
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < 2 || y < 2 || x >= W - 2 || y >= H - 2) g.set(x, y, th.tree)

	// streets: a main avenue across, cross streets down, side streets every building row
	const midX = Math.floor(W / 2) - 1
	const streetRows: number[] = []
	for (let y = 9; y < H - 4; y += kind === "village" ? 8 : 9) streetRows.push(y)
	for (const sy of streetRows) g.rect(3, sy, W - 6, 2, "R")
	g.rect(midX, 3, 2, H - 6, "R")
	if (kind === "city") { g.rect(Math.floor(W / 4), 3, 2, H - 6, "R"); g.rect(Math.floor(W * 3 / 4), 3, 2, H - 6, "R") }

	// buildings sit just above a street, door on the street
	const wanted: { w: number, h: number, t: Tile }[] = []
	if (kind === "league") wanted.push({ w: 12, h: 7, t: "L" })
	wanted.push({ w: 6, h: 5, t: "N" })
	if (kind !== "village") wanted.push({ w: 5, h: 4, t: "A" })
	if (t.gym) wanted.push({ w: 8, h: 6, t: "Y" })
	const houses = kind === "city" ? 12 : kind === "town" ? 6 : kind === "league" ? 3 : 4
	for (let i = 0; i < houses; i++) wanted.push({ w: 4 + Math.floor(rand() * 2), h: 4, t: "H" })
	const isGround = (c: Tile) => c === th.ground
	for (const b of wanted) {
		let placed = false
		for (let tries = 0; tries < 300 && !placed; tries++) {
			const sy = streetRows[Math.floor(rand() * streetRows.length)]
			const by = sy - b.h, bx = 3 + Math.floor(rand() * (W - 6 - b.w))
			// a gap of one tile round every building
			if (by < 3 || !g.free(bx - 1, by - 1, b.w + 2, b.h + 1, isGround)) continue
			g.rect(bx, by, b.w, b.h, b.t)
			placed = true
		}
	}
	// a plaza with a fountain where the avenue meets the first street (cities and the league)
	if (kind === "city" || kind === "league") {
		const py = streetRows[streetRows.length - 1] + 3, px = midX - 3
		if (g.free(px, py, 8, 6, isGround)) { g.rect(px, py, 8, 6, "R"); g.rect(px + 1, py + 1, 6, 4, "O"); g.rect(px + 3, py + 2, 2, 2, "W") }
	}
	// gardens, trees and a pond on what's left
	for (let k = 0; k < W * H / 60; k++) {
		const x = 3 + Math.floor(rand() * (W - 6)), y = 3 + Math.floor(rand() * (H - 6))
		const roll = rand()
		const sz = roll < 0.5 ? 2 : 3
		if (!g.free(x - 1, y - 1, sz + 2, sz + 2, isGround)) continue
		g.rect(x, y, sz, sz, roll < 0.55 ? (th.accent === "O" ? "O" : th.accent) : roll < 0.85 ? th.tree : "W")
	}

	// exits toward each connected route, with a road in from the edge
	const exits: AreaExit[] = []
	const routes = r.routes.filter((x) => x.from === t.id || x.to === t.id)
	const perEdge: Record<Edge, number> = { n: 0, s: 0, e: 0, w: 0 }
	for (const route of routes) {
		const other = route.from === t.id ? route.to : route.from
		const edge = edgeToward(centreOf(t), routeEnd(r, route, other))
		const k = perEdge[edge]++
		const along = (len: number) => Math.floor(len / 2) + (k === 0 ? 0 : (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 6)
		let ex = 0, ey = 0, ax = 0, ay = 0
		if (edge === "n" || edge === "s") { ex = Math.max(3, Math.min(W - 4, along(W))); ey = edge === "n" ? 0 : H - 1; ax = ex; ay = edge === "n" ? 1 : H - 2 }
		else { ey = Math.max(3, Math.min(H - 4, along(H))); ex = edge === "w" ? 0 : W - 1; ay = ey; ax = edge === "w" ? 1 : W - 2 }
		// road from the exit to the street network
		carveRoad(g, ex, ey, edge, (c) => c === "R")
		exits.push({ x: ex, y: ey, to: route.id, arrive: { x: ax, y: ay } })
	}
	const spawn = { x: midX, y: streetRows[0] }
	return { zoneId: t.id, kind: "town", name: t.name, width: W, height: H, tiles: g.toString(), exits, spawn, wild: false }
}

/** Paves a 2-wide road straight in from an edge until it meets a street (or the middle). */
function carveRoad(g: Grid, ex: number, ey: number, edge: Edge, stop: (c: Tile) => boolean) {
	const [dx, dy] = { n: [0, 1], s: [0, -1], w: [1, 0], e: [-1, 0] }[edge]
	let x = ex, y = ey
	for (let i = 0; i < Math.max(g.w, g.h); i++) {
		if (i > 2 && stop(g.get(x, y))) break
		const t: Tile = BUILDING.has(g.get(x, y)) ? g.get(x, y) : "R"
		if (t === "R") { g.set(x, y, "R"); g.set(x + Math.abs(dy), y + Math.abs(dx), "R") }
		else break
		x += dx; y += dy
		if (!g.in(x, y)) break
	}
}
const BUILDING = new Set<Tile>(["H", "N", "A", "Y", "L"])

// ---------------------------------------------------------------- routes
function routeArea(r: Region, route: Route, rand: () => number): AreaMap {
	const th = themeFor(route.biome)
	const cave = th === THEMES.cave
	const water = ["river", "riverside", "lake", "pond", "beach"].includes(route.biome)
	// laid out bottom (start) → top (end), then turned to match the direction on the region map
	const VW = 26, VH = Math.max(36, Math.min(72, Math.round(route.path.length * 1.6)))
	const g = new Grid(VW, VH, th.ground)
	for (let y = 0; y < VH; y++) for (let x = 0; x < VW; x++) if (x < 2 || x >= VW - 2) g.set(x, y, th.tree)
	// terrain features
	const blobs = Math.round(VH / 4)
	for (let k = 0; k < blobs; k++) {
		const cx = 3 + Math.floor(rand() * (VW - 6)), cy = 3 + Math.floor(rand() * (VH - 6))
		const rr = 1.5 + rand() * 3.5
		const roll = rand()
		const tile: Tile = cave ? (roll < 0.35 ? "M" : roll < 0.45 && route.biome !== "cave" ? "W" : "K")
			: roll < 0.42 ? th.tall
				: roll < 0.62 ? th.tree
					: roll < 0.72 && (water || rand() < 0.4) ? "W"
						: roll < 0.85 ? (th === THEMES.grass ? "O" : th.accent)
							: th === THEMES.volcano ? "V" : th.tall
		for (let y = Math.floor(cy - rr); y <= cy + rr; y++) for (let x = Math.floor(cx - rr); x <= cx + rr; x++) {
			if (g.in(x, y) && x >= 2 && x < VW - 2 && Math.hypot(x - cx, y - cy) <= rr) g.set(x, y, tile)
		}
	}
	// sand round water on beaches / rivers
	if (water) for (let y = 1; y < VH - 1; y++) for (let x = 2; x < VW - 2; x++) {
		if (g.get(x, y) !== "W" && g.get(x, y) !== "B" && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => g.get(x + a, y + b) === "W") && rand() < 0.7) g.set(x, y, "S")
	}
	// the path: winds from the bottom middle to the top middle, two wide; bridges over water, tunnels through rock
	const pathTiles: [number, number][] = []
	let px = Math.floor(VW / 2) - 1
	for (let y = VH - 1; y >= 0; y--) {
		if (y < VH - 3 && y > 3 && rand() < 0.3) px = Math.max(4, Math.min(VW - 6, px + (rand() < 0.5 ? -1 : 1)))
		if (y <= 3) px += Math.sign(Math.floor(VW / 2) - 1 - px)
		for (const x of [px, px + 1]) {
			const c = g.get(x, y)
			g.set(x, y, c === "W" ? "B" : cave ? "K" : c === "M" || c === "V" ? "K" : "P")
			pathTiles.push([x, y])
		}
		// keep a step sideways open when the path shifts
		const c2 = g.get(px - 1, y)
		if (c2 === th.tree || c2 === "M") g.set(px - 1, y, cave ? "K" : th.ground)
	}
	// tall grass fringes right beside the path, so walking it can turn up Pokémon
	for (let k = 0; k < VH / 3; k++) {
		const [x, y] = pathTiles[Math.floor(rand() * pathTiles.length)]
		const side = rand() < 0.5 ? -1 : 2
		for (let j = 0; j < 3; j++) for (let i = 0; i < 2; i++) {
			const nx = x + side + (side < 0 ? -i : i), ny = y + j
			if (g.in(nx, ny) && nx >= 2 && nx < VW - 2 && (g.get(nx, ny) === th.ground)) g.set(nx, ny, th.tall)
		}
	}
	// a sign of life: a few trainers' clearings (flowers) for later
	const vExits = [
		{ x: Math.floor(VW / 2) - 1, y: VH - 1, to: route.from, arrive: { x: Math.floor(VW / 2) - 1, y: VH - 2 } },
		{ x: Math.floor(VW / 2) - 1, y: 0, to: route.to, arrive: { x: Math.floor(VW / 2) - 1, y: 1 } },
	]
	for (const e of vExits) for (const x of [e.x, e.x + 1]) for (const y of [e.y, e.arrive.y]) g.set(x, y, cave ? "K" : "P")

	// turn it to face the way the route runs on the region map
	const from = routeEnd(r, route, route.from), to = routeEnd(r, route, route.to)
	const dir = edgeToward(from, to) // the end town is this way
	const map = (x: number, y: number): [number, number] => dir === "n" ? [x, y] : dir === "s" ? [VW - 1 - x, VH - 1 - y] : dir === "e" ? [VH - 1 - y, x] : [y, VW - 1 - x]
	const horiz = dir === "e" || dir === "w"
	const W = horiz ? VH : VW, H = horiz ? VW : VH
	const out = new Grid(W, H, th.tree)
	for (let y = 0; y < VH; y++) for (let x = 0; x < VW; x++) { const [nx, ny] = map(x, y); out.set(nx, ny, g.get(x, y)) }
	const exits = vExits.map((e) => {
		const [x, y] = map(e.x, e.y), [ax, ay] = map(e.arrive.x, e.arrive.y)
		return { x, y, to: e.to, arrive: { x: ax, y: ay } }
	})
	return { zoneId: route.id, kind: "route", name: route.name, width: W, height: H, tiles: out.toString(), exits, spawn: exits[0].arrive, wild: true }
}

/** Builds the area map for every town and route of a region. */
export function generateAreas(r: Region): AreaMap[] {
	const out: AreaMap[] = []
	for (const t of r.towns) out.push(townArea(r, t, rng(hashSeed(`${r.seed}:${t.id}:${t.name}`))))
	for (const route of r.routes) out.push(routeArea(r, route, rng(hashSeed(`${r.seed}:${route.id}`))))
	return out
}

/** Tiles reachable on foot inside an area from (x, y). */
export function areaReachable(a: Pick<AreaMap, "tiles" | "width" | "height">, x: number, y: number): Uint8Array {
	const seen = new Uint8Array(a.width * a.height)
	const stack = [[x, y]]
	while (stack.length) {
		const [cx, cy] = stack.pop()!
		if (cx < 0 || cy < 0 || cx >= a.width || cy >= a.height) continue
		const i = cy * a.width + cx
		if (seen[i] || !WALKABLE.has(a.tiles[i] as Tile)) continue
		seen[i] = 1
		stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1])
	}
	return seen
}
