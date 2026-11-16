// Game state for the /play interface. Trainers, Pokémon and inventory live on the server (Supabase) and stay in sync
// across devices through Realtime. The open encounter and the journal are still per-device until encounters move to
// the server (phase 6/7). UI code only talks to `game`.
import { browser } from "$app/environment"
import type { GameData } from "./gameData"
import { loadGameData } from "./gameData"
import { withCustomSpecies } from "./tools/customSpecies"
import { repo, type TrainerProgress, type TrainerRow } from "./repo"
import { applyLevelUp, type LevelUpChoices } from "./levelup"
import { campaignDb, friendlyError } from "./supabase"
import {
	addCaughtPokemon, applyDamage, catchDc, filterPool, heal, movePokemon, pick, rollPokemon, type Location,
} from "./rules"
import { DEFAULT_SETTINGS, type CampaignSettings, type Encounter, type OwnedPokemon, type Trainer } from "./types"

const LOCAL_PREFIX = "poke5e-table-companion:v2"

type LocalState = { encounter: Encounter | null, log: string[] }

export type GameContext = {
	campaignId: string,
	userId: string,
	isDm: boolean,
	settings: Partial<CampaignSettings>,
}

class Game {
	data = $state<GameData | null>(null)
	ctx = $state<GameContext | null>(null)
	trainers = $state<TrainerRow[]>([])
	trainer = $state<Trainer | null>(null)
	/** Player signed in but has no trainer in this campaign yet. */
	needsTrainer = $state(false)
	loading = $state(false)
	encounter = $state<Encounter | null>(null)
	settings = $state<CampaignSettings>(DEFAULT_SETTINGS)
	log = $state<string[]>([])
	error = $state<string | null>(null)
	toast = $state<string | null>(null)
	private toastTimer: ReturnType<typeof setTimeout> | undefined
	private unsubscribe: (() => void) | null = null
	private unsubscribeSpecies: (() => void) | null = null
	private refreshTimer: ReturnType<typeof setTimeout> | undefined
	private initKey: string | null = null

	get isDm() { return this.ctx?.isDm ?? false }
	/** Party size for the current trainer: the DM's per-trainer override, else the campaign setting. */
	get partyLimit(): number { return this.trainers.find((x) => x.id === this.trainer?.id)?.party_size ?? this.settings.partySize }

	async init(ctx: GameContext) {
		const key = `${ctx.userId}:${ctx.campaignId}`
		this.ctx = ctx
		this.settings = { ...DEFAULT_SETTINGS, ...ctx.settings } as CampaignSettings
		if (this.initKey === key) return
		this.initKey = key
		this.close()
		this.trainer = null
		this.needsTrainer = false
		this.loading = true
		this.error = null
		try {
			await this.loadCustomSpecies(ctx.campaignId)
			this.unsubscribeSpecies?.()
			this.unsubscribeSpecies = browser ? repo.subscribeCustomSpecies(ctx.campaignId, () => void this.loadCustomSpecies(ctx.campaignId).catch(() => {})) : null
			this.trainers = await repo.trainers(ctx.campaignId)
			const local = browser ? readLocal(this.localKey) : null
			this.encounter = local?.encounter ?? null
			this.log = local?.log ?? []
			const mine = this.trainers.find((t) => t.owner_id === ctx.userId)
			const remembered = ctx.isDm ? readRemembered(ctx.campaignId) : null
			const pickId = (remembered && this.trainers.some((t) => t.id === remembered) ? remembered : null)
				?? mine?.id ?? (ctx.isDm ? this.trainers[0]?.id : undefined)
			if (pickId) await this.selectTrainer(pickId)
			else this.needsTrainer = !ctx.isDm
		} catch (e) {
			this.error = friendlyError(e)
		} finally {
			this.loading = false
		}
	}

	/** Merges this campaign's DM-made species into the game data (re-run when the DM edits them). */
	async loadCustomSpecies(campaignId: string) {
		const [base, custom] = await Promise.all([loadGameData(), repo.customSpecies(campaignId)])
		if (this.ctx?.campaignId === campaignId) this.data = withCustomSpecies(base, custom)
	}

	/** DM: switch which trainer the board shows. Players only ever see their own. */
	async selectTrainer(trainerId: string) {
		this.close()
		const { trainer } = await repo.load(trainerId)
		this.trainer = trainer
		this.needsTrainer = false
		if (this.ctx?.isDm) rememberTrainer(this.ctx.campaignId, trainerId)
		this.unsubscribe = repo.subscribe(trainerId, () => this.scheduleRefresh())
	}

	private close() {
		this.unsubscribe?.()
		this.unsubscribe = null
	}

	private scheduleRefresh() {
		clearTimeout(this.refreshTimer)
		this.refreshTimer = setTimeout(() => void this.refresh(), 120)
	}

	async refresh() {
		if (!this.trainer) return
		try {
			const id = this.trainer.id
			const { trainer } = await repo.load(id)
			if (this.trainer?.id === id) this.trainer = trainer
			if (this.ctx) this.trainers = await repo.trainers(this.ctx.campaignId)
		} catch (e) {
			this.notify(friendlyError(e))
		}
	}

	private get localKey() { return `${LOCAL_PREFIX}:${this.ctx?.userId}:${this.ctx?.campaignId}` }

	private persistLocal() {
		if (!browser || !this.ctx) return
		try {
			localStorage.setItem(this.localKey, JSON.stringify({ encounter: this.encounter, log: this.log.slice(-200) } satisfies LocalState))
		} catch { /* storage blocked: state still lives in memory */ }
	}

	notify(message: string) {
		this.toast = message
		clearTimeout(this.toastTimer)
		this.toastTimer = setTimeout(() => this.toast = null, 2600)
	}

	private record(message: string) {
		this.log = [...this.log, `${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${message}`]
		this.persistLocal()
	}

	/** Runs a server write with an optimistic local change; on failure, reloads the truth and shows why. */
	private async write(optimistic: Trainer | null, action: () => Promise<unknown>, message?: string) {
		const before = this.trainer
		if (optimistic) this.trainer = optimistic
		try {
			await action()
			if (message) this.record(message)
		} catch (e) {
			this.trainer = before
			this.notify(friendlyError(e))
			await this.refresh()
		}
	}

	// ---------- derived helpers ----------
	species = (id: string) => this.data?.species.get(id)
	pokemonName = (p: OwnedPokemon) => p.nickname || this.species(p.speciesId)?.name || p.speciesId
	get party(): OwnedPokemon[] {
		return this.trainer ? this.trainer.party.map((id) => this.trainer!.pokemon[id]).filter(Boolean) : []
	}
	private snapshot(): Trainer { return $state.snapshot(this.trainer) as Trainer }

	// ---------- trainers ----------
	async createMyTrainer(name: string) {
		if (!this.ctx) return
		try {
			const id = await repo.createMyTrainer(this.ctx.campaignId, name)
			this.trainers = await repo.trainers(this.ctx.campaignId)
			await this.selectTrainer(id)
		} catch (e) {
			this.notify(friendlyError(e))
		}
	}

	/** DM: make a trainer for a player (ownerId) or an NPC (null). */
	async createTrainerFor(ownerId: string | null, name: string) {
		if (!this.ctx) return
		try {
			const id = await repo.createTrainer(this.ctx.campaignId, ownerId, name)
			this.trainers = await repo.trainers(this.ctx.campaignId)
			await this.selectTrainer(id)
		} catch (e) {
			this.notify(friendlyError(e))
		}
	}

	rename(name: string) {
		const t = this.trainer
		const clean = name.trim()
		if (!t || !clean || clean === t.name) return
		void this.write({ ...this.snapshot(), name: clean }, () => repo.rename(t.id, clean))
	}

	// ---------- Pokémon ----------
	updatePokemon(p: OwnedPokemon, message?: string) {
		if (!this.trainer) return
		const next = { ...this.snapshot(), pokemon: { ...this.snapshot().pokemon, [p.id]: $state.snapshot(p) as OwnedPokemon } }
		void this.write(next, () => repo.updatePokemon(p), message)
	}

	move(pokemonId: string, to: Location, index: number | null = null) {
		if (!this.trainer) return
		let next: Trainer
		try {
			next = movePokemon(this.snapshot(), pokemonId, to, index, { ...this.settings, partySize: this.partyLimit })
		} catch (e) {
			return this.notify(e instanceof Error ? e.message : String(e))
		}
		const name = this.pokemonName(this.trainer.pokemon[pokemonId])
		const where = to.area === "party" ? "party" : this.trainer.boxes[to.box]?.name
		const wasHere = to.area === "party" ? this.trainer.party.includes(pokemonId) : this.trainer.boxes[to.box]?.pokemon.includes(pokemonId)
		void this.write(next, () => repo.arrange(next), wasHere ? undefined : `${name} moved to ${where}.`)
	}

	addBox() {
		const t = this.trainer
		if (!t) return
		const names = [...t.boxes.map((b) => b.name), `Box ${t.boxes.length + 1}`]
		void this.write({ ...this.snapshot(), boxes: [...this.snapshot().boxes, { name: names.at(-1)!, pokemon: [] }] }, () => repo.setBoxNames(t.id, names))
	}

	async healAll() {
		const t = this.trainer
		if (!t) return
		const healed = Object.values(this.snapshot().pokemon).map(heal)
		await this.write(
			{ ...this.snapshot(), pokemon: Object.fromEntries(healed.map((p) => [p.id, p])) },
			() => Promise.all(healed.map((p) => repo.updatePokemon(p))),
			"Party healed at the Pokémon Center.",
		)
		this.notify("Your Pokémon are fighting fit!")
	}

	/** DM: give the current trainer a newly rolled Pokémon, to the party (if there's room) or straight to the PC. */
	async givePokemon(speciesId: string, level: number, opts: { shiny?: boolean, to?: "party" | "pc" } = {}) {
		const t = this.trainer
		const sp = this.species(speciesId)
		if (!t || !sp || !this.ctx || !this.isDm) return
		const p = rollPokemon(sp, level, { shinyOdds: opts.shiny ? 1 : this.settings.shinyOdds })
		await this.addOwned(p, `${t.name} received ${sp.name} (Lv ${p.level}).`, opts.to === "pc")
	}

	/** The current trainer's database row (stat sheet, HP, party size...). */
	get trainerRow(): TrainerRow | undefined { return this.trainers.find((x) => x.id === this.trainer?.id) }

	async saveTrainerSheet(sheet: Record<string, unknown>, hpCurrent: number | null): Promise<string | null> {
		const t = this.trainer
		if (!t || !this.ctx) return "Not loaded."
		try {
			await repo.updateTrainerSheet(t.id, sheet, hpCurrent)
			this.trainers = await repo.trainers(this.ctx.campaignId)
			return null
		} catch (e) {
			return friendlyError(e)
		}
	}

	/** Change a Pokémon's moves (anything it learns at its level or lower, or already knows; max 4). */
	async setMoves(p: OwnedPokemon, moveIds: string[]): Promise<string | null> {
		try {
			await repo.setMoves(p.id, moveIds)
			this.record(`${this.pokemonName(p)} now knows ${moveIds.map((id) => this.data?.moves.get(id)?.name ?? id).join(", ")}.`)
			await this.refresh()
			return null
		} catch (e) {
			return friendlyError(e)
		}
	}

	/** Use an item from the bag: quantity drops by one; medicine heals/cures the chosen Pokémon. Returns an error or null. */
	async useItem(itemId: string, target: string | null, heal: number, cures: string[], revive: boolean): Promise<string | null> {
		const t = this.trainer
		if (!t) return "Not loaded."
		try {
			await repo.useItem(t.id, itemId, target, heal, cures, revive)
			const name = this.data?.items.get(itemId)?.name ?? itemId
			const p = target ? t.pokemon[target] : undefined
			this.record(`Used ${name}${p ? ` on ${this.pokemonName(p)}` : ""}.`)
			await this.refresh()
			return null
		} catch (e) {
			return friendlyError(e)
		}
	}

	/** DM: stores a Pokémon on the current trainer and marks it caught in their Pokédex. */
	private async addOwned(p: OwnedPokemon, message: string, toPc = false): Promise<string | null> {
		const t = this.trainer
		if (!t || !this.ctx) return null
		const limit = this.partyLimit
		const { trainer: next, placedIn } = addCaughtPokemon(this.snapshot(), p, { ...this.settings, partySize: toPc ? 0 : limit })
		const at = placedIn === "party"
			? { location: "party" as const, box: 0, slot: next.party.indexOf(p.id) }
			: (() => { const box = next.boxes.findIndex((b) => b.pokemon.includes(p.id)); return { location: "box" as const, box, slot: next.boxes[box].pokemon.indexOf(p.id) } })()
		const ctx = this.ctx
		await this.write(next, async () => {
			if (next.boxes.length > t.boxes.length) await repo.setBoxNames(t.id, next.boxes.map((b) => b.name))
			await repo.addPokemon(p, ctx.campaignId, t.id, at)
			await repo.setPokedex(t.id, next.pokedex)
		}, message)
		return placedIn
	}

	// ---------- level up (2024 rules; the server re-checks every choice) ----------
	/** Returns the error text, or null when the level-up was saved. */
	async levelUpPokemon(p: OwnedPokemon, choices: LevelUpChoices): Promise<string | null> {
		if (!this.data || !this.trainer) return "Not loaded."
		const before = $state.snapshot(p) as OwnedPokemon
		const r = applyLevelUp(before, choices, { species: this.species, evolutions: this.data.evolutions })
		if (r.errors.length && !this.isDm) return r.errors.join(" ")
		try {
			await repo.levelUpPokemon(p.id, { speciesId: choices.speciesId, hpGain: r.hpGain, attributes: choices.attributes, moves: r.pokemon.moves, abilityId: choices.abilityId })
		} catch (e) {
			return friendlyError(e)
		}
		const evolved = choices.speciesId !== before.speciesId
		const name = this.pokemonName(before)
		this.record(evolved
			? `${name} evolved into ${this.species(choices.speciesId)?.name} and reached level ${r.pokemon.level}!`
			: `${name} grew to level ${r.pokemon.level}!`)
		await this.refresh()
		return null
	}

	/** While the DM's milestone switch is on: the level players may take their Pokémon to without EXP (null = EXP only).
	 *  Read fresh, since the DM can flip the switch at any time. */
	async pokemonMilestoneCap(): Promise<number | null> {
		if (!this.ctx) return null
		const { data } = await campaignDb.from("campaigns").select("settings").eq("id", this.ctx.campaignId).maybeSingle()
		const st = (data?.settings ?? {}) as { trainerLeveling?: string, milestoneUnlocked?: boolean, pokemonMilestoneLevel?: number | null }
		return st.trainerLeveling === "milestone" && st.milestoneUnlocked && st.pokemonMilestoneLevel ? Math.min(20, st.pokemonMilestoneLevel) : null
	}

	async trainerProgress(): Promise<TrainerProgress | null> {
		if (!this.trainer) return null
		try { return await repo.trainerProgress(this.trainer.id) } catch { return null }
	}

	async levelUpTrainer(): Promise<string | null> {
		const t = this.trainer
		if (!t) return "Not loaded."
		try {
			const level = await repo.levelUpTrainer(t.id)
			this.record(`${t.name} reached trainer level ${level}!`)
			await this.refresh()
			return null
		} catch (e) {
			return friendlyError(e)
		}
	}

	// ---------- encounters (DM preview until server-side encounters land) ----------
	startWildEncounter(biome: string, level: number) {
		if (!this.data || !this.trainer || !this.isDm) return
		const pool = filterPool([...this.data.species.values()], { biome: biome || undefined, maxMinLevel: level })
		if (!pool.length) return this.notify("Nothing lives there at that level.")
		const species = pick(pool, Math.random)
		const wild = rollPokemon(species, level, { shinyOdds: this.settings.shinyOdds })
		const lead = this.party.find((p) => p.hp.current > 0) ?? null
		this.encounter = {
			id: wild.id, kind: "wild", title: "Wild encounter", biome: biome || null,
			enemies: [{ pokemon: wild, revealed: { hp: true, level: true, moves: false } }],
			activeEnemy: 0, activePokemonId: lead?.id ?? null,
			log: [`A wild ${wild.shiny ? "shiny " : ""}${species.name} appeared!`], outcome: "ongoing",
		}
		if (lead) this.encounter.log.push(`Go! ${this.pokemonName(lead)}!`)
		this.record(`Encountered a wild ${species.name} (Lv ${wild.level}).`)
		const t = this.trainer
		if (!t.pokedex.seen.includes(species.id)) {
			const pokedex = { ...t.pokedex, seen: [...t.pokedex.seen, species.id] }
			void this.write({ ...this.snapshot(), pokedex }, () => repo.setPokedex(t.id, pokedex))
		}
	}

	private say(line: string) {
		if (this.encounter) this.encounter = { ...this.encounter, log: [...this.encounter.log, line] }
		this.persistLocal()
	}

	get enemy(): OwnedPokemon | null {
		return this.encounter ? this.encounter.enemies[this.encounter.activeEnemy]?.pokemon ?? null : null
	}

	get activePokemon(): OwnedPokemon | null {
		const id = this.encounter?.activePokemonId
		return id && this.trainer ? this.trainer.pokemon[id] ?? null : null
	}

	/** The player rolled real dice: spend PP and apply the damage they report (0 for a miss). */
	useMove(moveId: string, damage: number) {
		const me = this.activePokemon
		const enemy = this.enemy
		if (!me || !enemy || !this.encounter || !this.data) return
		const move = this.data.moves.get(moveId)
		const known = me.moves.find((m) => m.moveId === moveId)
		if (!move || !known) return
		if (known.ppUsed >= move.pp) return this.notify("No PP left for that move.")
		this.updatePokemon({ ...me, moves: me.moves.map((m) => m.moveId === moveId ? { ...m, ppUsed: m.ppUsed + 1 } : m) })
		const hurt = applyDamage(enemy, damage)
		this.setEnemy(hurt)
		this.say(`${this.pokemonName(me)} used ${move.name}! ${damage > 0 ? `${damage} damage.` : "It missed."}`)
		if (hurt.hp.current === 0) {
			this.say(`The wild ${this.pokemonName(hurt)} fainted!`)
			this.encounter = { ...this.encounter!, outcome: "fainted" }
			this.record(`Defeated a wild ${this.pokemonName(hurt)}.`)
		}
	}

	takeDamage(amount: number) {
		const me = this.activePokemon
		if (!me) return
		const hurt = applyDamage(me, amount)
		this.updatePokemon(hurt)
		this.say(`${this.pokemonName(me)} took ${amount} damage.`)
		if (hurt.hp.current === 0) this.say(`${this.pokemonName(me)} fainted!`)
	}

	private setEnemy(p: OwnedPokemon) {
		if (!this.encounter) return
		const enemies = this.encounter.enemies.map((e, i) => i === this.encounter!.activeEnemy ? { ...e, pokemon: p } : e)
		this.encounter = { ...this.encounter, enemies }
		this.persistLocal()
	}

	catchDcFor(): number | null {
		const enemy = this.enemy
		const sp = enemy && this.species(enemy.speciesId)
		return enemy && sp ? catchDc(enemy, sp.sr, this.settings.edition) : null
	}

	/** Throw a ball: uses one, compares the real roll to the Poke5e catch DC. DM preview only for now. */
	async throwBall(itemId: string, roll: number) {
		const enemy = this.enemy
		const t = this.trainer
		if (!t || !enemy || !this.encounter) return
		if (!this.isDm) return this.notify("Your DM records catches for now.")
		const entry = t.inventory.find((i) => i.itemId === itemId)
		if (!entry || entry.quantity < 1) return this.notify("You're out of those.")
		const left = entry.quantity - 1
		await this.write(
			{ ...this.snapshot(), inventory: this.snapshot().inventory.map((i) => i.itemId === itemId ? { ...i, quantity: left } : i).filter((i) => i.quantity > 0) },
			() => repo.setInventory(t.id, itemId, left),
		)
		const dc = this.catchDcFor() ?? 99
		const ballName = this.data?.items.get(itemId)?.name ?? itemId
		if (roll >= dc) {
			const caught = $state.snapshot(enemy) as OwnedPokemon
			this.say(`Gotcha! ${this.pokemonName(caught)} was caught! (${roll} vs DC ${dc})`)
			this.encounter = { ...this.encounter!, outcome: "caught" }
			const placedIn = await this.addOwned(caught, `Caught ${this.pokemonName(caught)} with a ${ballName}.`)
			if (placedIn) this.say(placedIn === "party" ? `${this.pokemonName(caught)} joined the party.` : `${this.pokemonName(caught)} was sent to ${placedIn}.`)
		} else {
			this.say(`Oh no! It broke free! (${roll} vs DC ${dc})`)
		}
	}

	switchTo(pokemonId: string) {
		if (!this.encounter || !this.trainer) return
		const p = this.trainer.pokemon[pokemonId]
		if (!p || p.hp.current === 0) return this.notify("That Pokémon can't battle.")
		this.encounter = { ...this.encounter, activePokemonId: pokemonId }
		this.say(`Go! ${this.pokemonName(p)}!`)
	}

	run() {
		if (!this.encounter) return
		if (this.encounter.outcome === "ongoing") this.record("Got away safely.")
		this.encounter = null
		this.persistLocal()
	}
}

function readLocal(key: string): LocalState | null {
	try {
		const raw = localStorage.getItem(key)
		return raw ? JSON.parse(raw) as LocalState : null
	} catch {
		return null
	}
}

const REMEMBER_KEY = "table-companion:dm-trainer"
function readRemembered(campaignId: string): string | null {
	try { return JSON.parse(localStorage.getItem(REMEMBER_KEY) ?? "{}")[campaignId] ?? null } catch { return null }
}
function rememberTrainer(campaignId: string, trainerId: string) {
	try {
		const all = JSON.parse(localStorage.getItem(REMEMBER_KEY) ?? "{}")
		localStorage.setItem(REMEMBER_KEY, JSON.stringify({ ...all, [campaignId]: trainerId }))
	} catch { /* ignore */ }
}

export const game = new Game()
