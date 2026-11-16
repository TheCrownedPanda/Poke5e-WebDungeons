// Explore (random-path adventures) for the encounter panel: the party's expedition, live for every member.
// What's down a path is rolled here (tools/explore.ts, scaled to the party) and stored by the server
// (supabase …170500_explore.sql); battles then run themselves in the battle screen.
import { campaignDb as db, friendlyError } from "./supabase"
import { pokemonToRow } from "./repo"
import { game } from "./store.svelte"
import { battle } from "./battle.svelte"
import { NOTHING_TITLES, rollDrops, rollFind, rollPaths, rollShop, rollTrades, rollTrainer, rollWild, type Dir, type ForkOptions, type PartyMember, type Path, type PathKind, type Trail } from "./tools/explore"
import type { OwnedPokemon } from "./types"

export type ExpeditionEvent = {
	kind: PathKind | "end", dir: Dir, hint: string, title: string, done: Record<string, boolean>,
	/** an empty path that was close to a Pokémon: the trail continues at the next fork */
	speciesId?: string, clue?: number, steps?: number,
	drops?: { pokemonId: string, itemId: string, quantity: number }[],
	stock?: { itemId: string, price: number }[], keeper?: string,
	offers?: { pokemon: { species_id: string, level: number, shiny?: boolean, hp_max: number } }[], taken?: number[],
	itemId?: string, quantity?: number,
	result?: { outcome: "won" | "lost" | "ran", xpEach: number, money: number, drops?: { itemId: string, quantity: number, trainer: string, from: string }[] },
}
export type Expedition = {
	id: string, campaign_id: string, leader: string, members: string[], status: "active" | "ended", biome: string, step: number,
	paths: Path[], votes: Record<string, Dir>, event: ExpeditionEvent | null, encounter_id: string | null, log: string[], created_at: string, updated_at: string,
	/** the DM's step limit for this journey (null = no limit) */
	max_steps: number | null,
}

let seq = 0
let spriteCatalog: string[] | null = null
const sprites = async () => spriteCatalog ??= await fetch("/assets/trainers/index.json").then((r) => r.json()).then((d) => d.sprites ?? []).catch(() => [])

class ExploreState {
	campaignId = $state<string | null>(null)
	list = $state<Expedition[]>([])
	/** members of my expedition (names, sprites, parties) */
	party = $state<PartyMember[]>([])
	busy = $state(false)
	error = $state<string | null>(null)
	private channel: ReturnType<typeof db.channel> | null = null
	private timer: ReturnType<typeof setTimeout> | undefined

	/** my expedition (active, or the one that just ended with me on it) */
	get mine(): Expedition | null {
		const me = game.trainer?.id
		return me ? this.list.find((x) => x.status === "active" && x.members.includes(me)) ?? null : null
	}
	/** my expedition that just ended (blacked out), to show what happened */
	get lastEnded(): Expedition | null {
		const me = game.trainer?.id
		return me ? this.list.find((x) => x.status === "ended" && x.members.includes(me) && (x.event?.result?.outcome === "lost" || x.event?.kind === "end") && Date.now() - Date.parse(x.updated_at) < 1000 * 60 * 30) ?? null : null
	}
	/** other players' expeditions I could join */
	get joinable(): Expedition[] {
		const me = game.trainer?.id
		return this.list.filter((x) => x.status === "active" && (!me || !x.members.includes(me)))
	}
	/** is the DM letting players explore? (campaign setting, on unless switched off) */
	get enabled(): boolean { return game.settings.explore !== false }
	/** biomes the DM lets players explore (empty = all) */
	get biomes(): { id: string, name: string }[] {
		const all = game.data?.biomes ?? []
		const allowed = game.settings.exploreBiomes ?? []
		return allowed.length ? all.filter((b) => allowed.includes(b.id)) : all
	}

	/** me alone, before the party is loaded from the server */
	private myMember(): PartyMember[] {
		const t = game.trainer
		return t ? [{ trainerId: t.id, name: t.name, avatar: null, icon: null, level: t.level, party: game.party.map((p) => ({ speciesId: p.speciesId, level: p.level, shiny: p.shiny, hp: p.hp.current, hpMax: p.hp.max })) }] : []
	}
	/** what the fork generator needs: the trail, and which Pokémon a fresh wild path leads to (rolled for the party) */
	private forkOptions(biome: string, step: number, trail: Trail | null): ForkOptions {
		const data = game.data
		if (!data) return {}
		const all = [...data.species.values()]
		const party = this.party.length ? this.party : this.myMember()
		const seen = new Set([...(game.trainer?.pokedex.seen ?? []), ...(game.trainer?.pokedex.caught ?? [])])
		return {
			trail,
			lead: () => data.species.get(rollWild(all, party, biome, step)[0]?.speciesId ?? ""),
			species: (id) => data.species.get(id),
			known: (id) => seen.has(id),
		}
	}

	async watch(campaignId: string) {
		if (this.campaignId === campaignId && this.channel) return
		if (this.channel) void db.removeChannel(this.channel)
		this.campaignId = campaignId
		await this.reload()
		this.channel = db.channel(`explore:${campaignId}:${++seq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_expeditions", filter: `campaign_id=eq.${campaignId}` }, () => this.soon())
			.subscribe((status) => { if (status === "SUBSCRIBED") this.soon() })
	}

	private soon() {
		clearTimeout(this.timer)
		this.timer = setTimeout(() => void this.reload(), 120)
	}

	async reload() {
		if (!this.campaignId) return
		const since = new Date(Date.now() - 1000 * 60 * 60 * 12).toISOString()
		const { data, error } = await db.from("campaign_expeditions").select("*").eq("campaign_id", this.campaignId)
			.or(`status.eq.active,updated_at.gt.${since}`).order("created_at", { ascending: false }).limit(30)
		if (error) { this.error = friendlyError(error); return }
		this.list = (data ?? []) as Expedition[]
		await this.loadParty()
	}

	async loadParty() {
		const x = this.mine
		if (!x) { this.party = []; return }
		const { data } = await db.rpc("expedition_party", { _expedition: x.id })
		this.party = (data ?? []) as PartyMember[]
	}

	private async call(fn: string, args: Record<string, unknown>): Promise<{ data?: unknown, error?: string }> {
		this.busy = true
		const { data, error } = await db.rpc(fn, args)
		this.busy = false
		if (error) { this.error = friendlyError(error); return { error: this.error } }
		this.error = null
		this.soon()
		return { data }
	}

	start(biome: string) {
		const me = game.trainer
		if (!me) return Promise.resolve({ error: "No trainer." })
		return this.call("expedition_start", { _trainer: me.id, _biome: biome, _paths: rollPaths(0, Math.random, this.forkOptions(biome, 0, null)) })
	}
	join(id: string) { return this.call("expedition_join", { _expedition: id, _trainer: game.trainer?.id }) }
	leave() { return this.mine ? this.call("expedition_leave", { _expedition: this.mine.id, _trainer: game.trainer?.id }) : Promise.resolve({}) }

	/** pick a way; when everyone has picked (or it's just me), whoever picked last leads the party down it */
	async vote(dir: Dir) {
		const x = this.mine
		if (!x) return
		const r = await this.call("expedition_vote", { _expedition: x.id, _trainer: game.trainer?.id, _dir: dir })
		const res = r.data as { everyone: boolean, winner: Dir } | undefined
		if (res?.everyone) await this.go(res.winner)
	}

	/** walk down a path: roll what's there (scaled to the party) and send it to the server */
	async go(dir: Dir) {
		const x = this.mine
		const data = game.data
		if (!x || !data || !this.campaignId) return
		const path = x.paths.find((p) => p.dir === dir)
		if (!path) return
		await this.loadParty()
		const party = this.party.length ? this.party : []
		const all = [...data.species.values()]
		const row = (p: OwnedPokemon) => pokemonToRow(p, this.campaignId!, null)
		let args: Record<string, unknown> = { _expedition: x.id, _dir: dir }
		const name = (id: string) => data.species.get(id)?.name ?? id
		switch (path.kind) {
		case "wild": {
			const lead = path.speciesId ? data.species.get(path.speciesId) : undefined
			const mons = rollWild(all, party, x.biome, x.step, Math.random, game.settings.shinyOdds, lead)
			const names = [...new Set(mons.map((p) => name(p.speciesId)))]
			const drops = rollDrops(mons, (id) => data.species.get(id), data.items, data.itemFolders, x.biome)
			args = { ...args, _event: { kind: "wild", title: `Wild ${names.join(" and ")} appeared!`, drops }, _pokemon: mons.map(row) }
			break
		}
		case "trainer": {
			const t = rollTrainer(all, party, x.biome, x.step, await sprites())
			args = { ...args, _event: { kind: "trainer", title: `${t.name} wants to battle!` }, _pokemon: t.pokemon.map(row), _npc: { name: t.name, avatar: t.avatar, prize: t.prize } }
			break
		}
		case "shop": {
			const s = rollShop(data.items, party)
			args = { ...args, _event: { kind: "shop", title: `A ${s.keeper.toLowerCase()} has wares for sale.`, keeper: s.keeper, stock: s.stock } }
			break
		}
		case "trader": {
			const offers = rollTrades(all, party, x.biome).map((p) => ({ pokemon: row(p) }))
			args = { ...args, _event: { kind: "trader", title: "A traveller wants to trade Pokémon.", keeper: "Traveller", offers } }
			break
		}
		case "nothing":
			args = { ...args, _event: { kind: "nothing", title: path.speciesId ? "Nothing here… but something is close by." : NOTHING_TITLES[Math.floor(Math.random() * NOTHING_TITLES.length)] } }
			break
		case "center": args = { ...args, _event: { kind: "center", title: "A Pokémon Center! Time for a rest." } }; break
		case "item": {
			const f = rollFind(data.items, party) ?? { itemId: [...data.items.values()].find((i) => /^potion$/i.test(i.name))?.id ?? "potion", quantity: 1, name: "Potion" }
			args = { ...args, _event: { kind: "item", title: `You found ${f.quantity > 1 ? `${f.quantity}× ` : ""}${f.name}!`, itemId: f.itemId, quantity: f.quantity } }
			break
		}
		}
		const r = await this.call("expedition_go", args)
		const enc = (r.data as { encounter?: string } | undefined)?.encounter
		if (enc) await battle.open(enc)
	}

	/** done here: on to the next fork */
	async next() {
		const x = this.mine
		if (!x) return
		if (battle.openId && battle.openId === x.encounter_id) await battle.open(null)
		const ev = x.event
		const trail = ev?.kind === "nothing" && ev.speciesId ? { speciesId: ev.speciesId, clue: ev.clue ?? 0 } : null
		await this.call("expedition_next", { _expedition: x.id, _paths: rollPaths(x.step, Math.random, this.forkOptions(x.biome, x.step, trail)) })
	}
	heal() { return this.mine ? this.call("expedition_heal", { _expedition: this.mine.id }).then((r) => { void game.refresh(); return r }) : Promise.resolve({}) }
	async buy(itemId: string, quantity: number) {
		if (!this.mine) return {}
		const r = await this.call("expedition_buy", { _expedition: this.mine.id, _trainer: game.trainer?.id, _item: itemId, _quantity: quantity })
		await game.refresh()
		return r
	}
	async trade(give: string, offer: number) {
		if (!this.mine) return {}
		const r = await this.call("expedition_trade", { _expedition: this.mine.id, _trainer: game.trainer?.id, _give: give, _offer: offer })
		await game.refresh()
		return r
	}
	async claim() {
		if (!this.mine) return {}
		const r = await this.call("expedition_claim", { _expedition: this.mine.id, _trainer: game.trainer?.id })
		await game.refresh()
		return r
	}
}

export const explore = new ExploreState()
