// Overworld: the DM's active region (the overview map), the generated area map for each town and route (where players
// actually walk, like a game's local maps), everyone's position (live), walking, travelling between areas through
// their exits, and wild Pokémon in tall grass / caves / swamp. Steps are checked by the server; the screen moves first
// so walking feels instant.
import { campaignDb as db, friendlyError } from "./supabase"
import { game } from "./store.svelte"
import { pokemonToRow } from "./repo"
import { rollPokemon } from "./rules"
import { filterPool, toEncounterSpecies } from "./tools/generator"
import { ENCOUNTER_TILES, tileAt, WALKABLE, zoneAt, type Region, type RegionSize, type Route, type Tile } from "./region/region"
import type { AreaMap } from "./region/area"

export type Facing = "up" | "down" | "left" | "right"
export type WorldPosition = {
	trainer_id: string, campaign_id: string, region_id: string, x: number, y: number, facing: Facing, updated_at: string,
	name?: string, avatar?: string | null,
	/** inside a town / route's area map (null = on the region overview) */
	area_id?: string | null, ax?: number, ay?: number,
}
export type RegionRow = { id: string, name: string, seed: string, size: string, width: number, height: number, tiles: string, meta: Pick<Region, "towns" | "routes"> }
type AreaRow = { zone_id: string, kind: "town" | "route", name: string, width: number, height: number, tiles: string, exits: AreaMap["exits"], spawn: AreaMap["spawn"], wild: boolean }

let seq = 0
/** steps of grace after a wild encounter before the next can happen */
const GRACE_STEPS = 6

export const regionFromRow = (r: RegionRow): Region => ({
	name: r.name, seed: r.seed, size: r.size as RegionSize, width: r.width, height: r.height, tiles: r.tiles,
	towns: r.meta?.towns ?? [], routes: r.meta?.routes ?? [],
})
const areaFromRow = (a: AreaRow): AreaMap => ({ zoneId: a.zone_id, kind: a.kind, name: a.name, width: a.width, height: a.height, tiles: a.tiles, exits: a.exits, spawn: a.spawn, wild: a.wild })

/** Picks a wild Pokémon for a route zone: a species from the zone's biome that can appear at those levels. */
export function rollWild(zone: { biome: string, minLevel: number, maxLevel: number }, rand: () => number = Math.random) {
	const data = game.data
	if (!data) return null
	const all = [...data.species.values()].filter((s) => !s.id.includes("-mega") && !s.id.includes("-gmax"))
	const fits = (biome: string) => filterPool(all.map(toEncounterSpecies), { biome }).filter((s) => s.minLevel <= zone.maxLevel && !s.fk && !s.custom)
	let pool = fits(zone.biome)
	if (!pool.length) pool = fits("")
	if (!pool.length) return null
	// weaker species turn up more often (weight by 1 / (1 + SR))
	const weights = pool.map((s) => 1 / (1 + s.sr))
	let roll = rand() * weights.reduce((a, b) => a + b, 0), pickIdx = 0
	while (pickIdx < pool.length - 1 && (roll -= weights[pickIdx]) > 0) pickIdx++
	const species = data.species.get(pool[pickIdx].id)!
	const lo = Math.max(zone.minLevel, species.minLevel), hi = Math.max(lo, zone.maxLevel)
	const level = lo + Math.floor(rand() * (hi - lo + 1))
	return rollPokemon(species, level, { rng: rand })
}

type Step = { kind: "region", x: number, y: number, facing: Facing } | { kind: "area", x: number, y: number, facing: Facing }

class WorldState {
	campaignId = $state<string | null>(null)
	regionId = $state<string | null>(null)
	encounterRate = $state(10)
	/** players only see the World when the DM has switched it on */
	enabled = $state(false)
	region = $state<Region | null>(null)
	/** area maps of the active region, by town / route id */
	areas = $state<Record<string, AreaMap>>({})
	positions = $state<WorldPosition[]>([])
	error = $state<string | null>(null)
	/** last thing that happened (for the screen's message line) */
	note = $state<string | null>(null)
	private channel: ReturnType<typeof db.channel> | null = null
	private loadedRegion: string | null = null
	private sending = false
	/** single steps / travels waiting to be sent, in order */
	private queue: (Step | { kind: "travel", to: string } | { kind: "enter", to: string })[] = []
	private grace = 0

	async watch(campaignId: string) {
		if (this.campaignId === campaignId && this.channel) return
		this.stop()
		this.campaignId = campaignId
		await this.reload()
		this.channel = db.channel(`world:${campaignId}:${++seq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_world_state", filter: `campaign_id=eq.${campaignId}` }, () => void this.reload())
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_world_positions", filter: `campaign_id=eq.${campaignId}` }, (p) => this.applyPosition(p))
			.on("postgres_changes", { event: "UPDATE", schema: "public", table: "campaign_regions", filter: `campaign_id=eq.${campaignId}` }, (p) => {
				if ((p.new as { id?: string }).id === this.regionId) { this.loadedRegion = null; void this.reload() }
			})
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_region_areas", filter: `campaign_id=eq.${campaignId}` }, () => { this.loadedRegion = null; void this.reload() })
			.subscribe((status) => { if (status === "SUBSCRIBED") void this.reload() })
	}

	stop() {
		if (this.channel) void db.removeChannel(this.channel)
		this.channel = null
	}

	private applyPosition(p: { eventType: string, new: unknown, old: unknown }) {
		const row = (p.eventType === "DELETE" ? p.old : p.new) as WorldPosition
		if (!row?.trainer_id) return
		if (p.eventType === "DELETE") { this.positions = this.positions.filter((x) => x.trainer_id !== row.trainer_id); return }
		// my own walking is drawn locally; ignore echoes while steps are still being sent
		if (row.trainer_id === game.trainer?.id && (this.sending || this.queue.length)) return
		const i = this.positions.findIndex((x) => x.trainer_id === row.trainer_id)
		this.positions = i < 0 ? [...this.positions, row] : this.positions.map((x) => x.trainer_id === row.trainer_id ? row : x)
	}

	async reload() {
		const id = this.campaignId
		if (!id) return
		const { data: st } = await db.from("campaign_world_state").select("region_id, encounter_rate, enabled").eq("campaign_id", id).maybeSingle()
		if (this.campaignId !== id) return
		this.enabled = !!st?.enabled
		this.regionId = (st?.region_id as string | null) ?? null
		this.encounterRate = (st?.encounter_rate as number | undefined) ?? 10
		if (!this.regionId) { this.region = null; this.areas = {}; this.positions = []; this.loadedRegion = null; return }
		if (this.loadedRegion !== this.regionId) {
			const [{ data, error }, { data: areaRows }] = await Promise.all([
				db.from("campaign_regions").select("*").eq("id", this.regionId).maybeSingle(),
				db.from("campaign_region_areas").select("*").eq("region_id", this.regionId),
			])
			if (error) { this.error = friendlyError(error); return }
			this.region = data ? regionFromRow(data as RegionRow) : null
			this.areas = Object.fromEntries(((areaRows ?? []) as AreaRow[]).map((a) => [a.zone_id, areaFromRow(a)]))
			this.loadedRegion = this.regionId
		}
		const { data: pos } = await db.from("campaign_world_positions").select("*").eq("campaign_id", id).eq("region_id", this.regionId)
		if (!this.sending && !this.queue.length) this.positions = (pos ?? []) as WorldPosition[]
	}

	get me(): WorldPosition | null { return this.positions.find((p) => p.trainer_id === game.trainer?.id) ?? null }
	/** the area map I'm in (null = on the region overview) */
	get myArea(): AreaMap | null { const id = this.me?.area_id; return id ? this.areas[id] ?? null : null }
	/** the route a town / route id belongs to (for encounter zones) */
	routeFor(zoneId: string): Route | null { return this.region?.routes.find((r) => r.id === zoneId) ?? null }

	/** Puts my trainer on the map (home town the first time). */
	async enter() {
		const t = game.trainer
		if (!t || !this.regionId) return
		const { data, error } = await db.rpc("world_enter", { _trainer: t.id })
		if (error) { this.error = friendlyError(error); return }
		this.setMine(data as WorldPosition)
	}
	private setMine(row: WorldPosition) {
		this.positions = [...this.positions.filter((x) => x.trainer_id !== row.trainer_id), row]
	}
	private patchMine(patch: Partial<WorldPosition>) {
		const me = this.me
		if (me) this.positions = this.positions.map((p) => p.trainer_id === me.trainer_id ? { ...p, ...patch } : p)
	}

	/** Go into a town / route's area map from the region overview. */
	enterArea(zoneId: string) {
		const a = this.areas[zoneId]
		if (!a || !this.me || this.me.area_id) return
		this.patchMine({ area_id: zoneId, ax: a.spawn.x, ay: a.spawn.y, facing: "down" })
		this.note = a.name
		this.queue.push({ kind: "enter", to: zoneId })
		void this.flush()
	}
	/** Back out to the region overview. */
	async leaveArea() {
		const t = game.trainer
		if (!t) return
		while (this.sending || this.queue.length) await new Promise((res) => setTimeout(res, 40))
		this.patchMine({ area_id: null })
		const { error } = await db.rpc("world_leave_area", { _trainer: t.id })
		if (error) this.error = friendlyError(error)
	}

	/** One step (on the region map, or inside an area). Returns false if blocked. */
	step(dx: number, dy: number): boolean {
		const me = this.me
		if (!me) return false
		const facing: Facing = dx > 0 ? "right" : dx < 0 ? "left" : dy > 0 ? "down" : "up"
		const area = this.myArea
		if (area) {
			const x = (me.ax ?? 0) + dx, y = (me.ay ?? 0) + dy
			const tile = x < 0 || y < 0 || x >= area.width || y >= area.height ? null : area.tiles[y * area.width + x] as Tile
			if (!tile || !WALKABLE.has(tile)) { this.patchMine({ facing }); return false }
			this.patchMine({ ax: x, ay: y, facing })
			this.queue.push({ kind: "area", x, y, facing })
			const exit = area.exits.find((e) => e.x === x && e.y === y)
			if (exit && this.areas[exit.to]) {
				// walked off the edge: on to the next town / route
				const next = this.areas[exit.to]
				const arrive = next.exits.find((e) => e.to === area.zoneId)?.arrive ?? next.spawn
				this.queue.push({ kind: "travel", to: exit.to })
				this.patchMine({ area_id: exit.to, ax: arrive.x, ay: arrive.y })
				this.note = next.name
				this.grace = Math.max(this.grace, 2)
			} else {
				this.afterAreaStep(area, tile)
			}
			void this.flush()
			return true
		}
		const r = this.region
		if (!r) return false
		const x = me.x + dx, y = me.y + dy
		const tile = tileAt(r, x, y)
		if (!tile || !WALKABLE.has(tile)) { this.patchMine({ facing }); return false }
		this.patchMine({ x, y, facing })
		this.queue.push({ kind: "region", x, y, facing })
		void this.flush()
		this.afterRegionStep(tile, x, y)
		return true
	}

	/** Sends queued steps to the server one at a time, in order (it only accepts single steps). */
	private async flush() {
		const t = game.trainer
		if (this.sending || !t) return
		this.sending = true
		try {
			while (this.queue.length) {
				const q = this.queue.shift()!
				const { error } = q.kind === "region" ? await db.rpc("world_move", { _trainer: t.id, _x: q.x, _y: q.y, _facing: q.facing })
					: q.kind === "area" ? await db.rpc("world_area_step", { _trainer: t.id, _x: q.x, _y: q.y, _facing: q.facing })
						: q.kind === "travel" ? await db.rpc("world_area_travel", { _trainer: t.id, _to: q.to })
							: await db.rpc("world_enter_area", { _trainer: t.id, _area: q.to })
				if (error) { this.queue = []; this.error = friendlyError(error); this.sending = false; await this.reload(); return }
			}
		} finally {
			this.sending = false
		}
		this.error = null
	}

	private afterRegionStep(tile: Tile, x: number, y: number) {
		const r = this.region!
		const z = zoneAt(r, x, y)
		if (z?.kind === "town" && tile === "R") {
			// walking into a town takes you into its map
			if (this.areas[z.town.id]) { this.enterArea(z.town.id); return }
			this.note = z.town.name
		}
		if (z?.kind === "route" && ENCOUNTER_TILES.has(tile)) this.maybeWild(z.route, tile)
	}

	private afterAreaStep(area: AreaMap, tile: Tile) {
		if (!area.wild || !ENCOUNTER_TILES.has(tile)) return
		const route = this.routeFor(area.zoneId)
		if (route) this.maybeWild(route, tile)
	}

	private maybeWild(route: Route, tile: Tile) {
		if (this.grace > 0) { this.grace--; return }
		if (Math.random() * 100 >= this.encounterRate) return
		this.grace = GRACE_STEPS
		void this.wild(route, tile)
	}

	private async wild(route: { name: string, biome: string, minLevel: number, maxLevel: number }, tile: Tile) {
		const t = game.trainer
		// caves have cave Pokémon whatever the route around them is
		const p = rollWild({ biome: tile === "K" ? "cave" : route.biome, minLevel: route.minLevel, maxLevel: route.maxLevel })
		if (!t || !p || !this.campaignId) return
		// let the step reach the server first (the encounter checks where the trainer stands)
		while (this.sending || this.queue.length) await new Promise((res) => setTimeout(res, 40))
		const name = game.species(p.speciesId)?.name ?? p.speciesId
		const { error } = await db.rpc("world_wild_encounter", {
			_trainer: t.id, _pokemon: pokemonToRow(p, this.campaignId, null), _title: `Wild ${name} · ${route.name}`, _biome: route.biome,
		})
		if (error) { this.error = friendlyError(error); return }
		this.note = `A wild ${name} appeared!`
	}

	// ---- DM
	async setActive(regionId: string | null) {
		if (!this.campaignId) return "No campaign."
		const { error } = await db.from("campaign_world_state").upsert({ campaign_id: this.campaignId, region_id: regionId, encounter_rate: this.encounterRate, updated_at: new Date().toISOString() })
		this.loadedRegion = null
		await this.reload()
		return error ? friendlyError(error) : null
	}
	/** DM: let players into the World (off = hidden from them, and everyone is taken out) */
	async setEnabled(on: boolean) {
		if (!this.campaignId) return "No campaign."
		this.enabled = on
		const { error } = await db.from("campaign_world_state").upsert({ campaign_id: this.campaignId, region_id: this.regionId, encounter_rate: this.encounterRate, enabled: on, updated_at: new Date().toISOString() })
		await this.reload()
		return error ? friendlyError(error) : null
	}
	async setRate(rate: number) {
		if (!this.campaignId) return "No campaign."
		this.encounterRate = Math.max(0, Math.min(100, Math.round(rate)))
		const { error } = await db.from("campaign_world_state").upsert({ campaign_id: this.campaignId, region_id: this.regionId, encounter_rate: this.encounterRate, updated_at: new Date().toISOString() })
		return error ? friendlyError(error) : null
	}
	/** DM: (re)build and save the area maps for a saved region. */
	async saveAreas(regionId: string, areas: AreaMap[]) {
		if (!this.campaignId) return "No campaign."
		const del = await db.from("campaign_region_areas").delete().eq("region_id", regionId)
		if (del.error) return friendlyError(del.error)
		const rows = areas.map((a) => ({ region_id: regionId, zone_id: a.zoneId, campaign_id: this.campaignId, kind: a.kind, name: a.name,
			width: a.width, height: a.height, tiles: a.tiles, exits: a.exits, spawn: a.spawn, wild: a.wild }))
		const ins = await db.from("campaign_region_areas").insert(rows)
		if (ins.error) return friendlyError(ins.error)
		if (regionId === this.regionId) { this.loadedRegion = null; await this.reload() }
		return null
	}
}

export const world = new WorldState()
