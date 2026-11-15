// Game state for the /play interface. Persists to localStorage until the Supabase campaign tables exist (phase 2/3),
// at which point `persist`/`restore` swap to the server and Realtime. UI code only talks to `game`.
import { browser } from "$app/environment"
import type { GameData } from "./gameData"
import { loadGameData } from "./gameData"
import {
	addCaughtPokemon, applyDamage, catchDc, filterPool, heal, movePokemon, pick, rollPokemon, type Location,
} from "./rules"
import { DEFAULT_SETTINGS, type CampaignSettings, type Encounter, type OwnedPokemon, type Trainer } from "./types"

const STORAGE_PREFIX = "poke5e-table-companion:v1"

type Saved = { trainer: Trainer, encounter: Encounter | null, settings: CampaignSettings, log: string[] }

function starterTrainer(data: GameData, name: string): Trainer {
	const t: Trainer = {
		id: "local", name, level: 1, exp: 0, money: 1000,
		party: [], boxes: [{ name: "Box 1", pokemon: [] }], pokemon: {},
		inventory: [{ itemId: "poke-ball", quantity: 5 }, { itemId: "potion", quantity: 2 }],
		pokedex: { seen: [], caught: [] },
	}
	const starter = data.species.get("pikachu") ?? [...data.species.values()][0]
	return addCaughtPokemon(t, rollPokemon(starter, 2), DEFAULT_SETTINGS).trainer
}

class Game {
	data = $state<GameData | null>(null)
	trainer = $state<Trainer | null>(null)
	encounter = $state<Encounter | null>(null)
	settings = $state<CampaignSettings>(DEFAULT_SETTINGS)
	log = $state<string[]>([])
	error = $state<string | null>(null)
	toast = $state<string | null>(null)
	private toastTimer: ReturnType<typeof setTimeout> | undefined
	/** Save slot: one per account and campaign. */
	private slot = $state<string | null>(null)

	async init(slot: string, trainerName = "New Trainer") {
		if (this.slot === slot && this.trainer) return
		this.slot = slot
		this.trainer = null
		try {
			this.data ??= await loadGameData()
			const saved = browser ? safeRead(this.key) : null
			this.trainer = saved?.trainer ?? starterTrainer(this.data, trainerName)
			this.encounter = saved?.encounter ?? null
			this.settings = { ...DEFAULT_SETTINGS, ...saved?.settings }
			this.log = saved?.log ?? []
			this.persist()
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e)
		}
	}

	private get key() { return `${STORAGE_PREFIX}:${this.slot}` }

	private persist() {
		if (!browser || !this.trainer || !this.slot) return
		try {
			localStorage.setItem(this.key, JSON.stringify({
				trainer: this.trainer, encounter: this.encounter, settings: this.settings, log: this.log.slice(-200),
			} satisfies Saved))
		} catch { /* storage full or blocked: state still lives in memory */ }
	}

	notify(message: string) {
		this.toast = message
		clearTimeout(this.toastTimer)
		this.toastTimer = setTimeout(() => this.toast = null, 2600)
	}

	private record(message: string) {
		this.log = [...this.log, `${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${message}`]
	}

	private commit(trainer: Trainer, message?: string) {
		this.trainer = trainer
		if (message) this.record(message)
		this.persist()
	}

	// ---------- derived helpers ----------
	species = (id: string) => this.data?.species.get(id)
	pokemonName = (p: OwnedPokemon) => p.nickname || this.species(p.speciesId)?.name || p.speciesId
	get party(): OwnedPokemon[] {
		return this.trainer ? this.trainer.party.map((id) => this.trainer!.pokemon[id]).filter(Boolean) : []
	}

	// ---------- trainer actions ----------
	rename(name: string) {
		if (this.trainer) this.commit({ ...this.trainer, name: name.trim() || this.trainer.name })
	}

	updatePokemon(p: OwnedPokemon, message?: string) {
		if (!this.trainer) return
		this.commit({ ...this.trainer, pokemon: { ...this.trainer.pokemon, [p.id]: p } }, message)
	}

	move(pokemonId: string, to: Location, index: number | null = null) {
		if (!this.trainer) return
		try {
			const name = this.pokemonName(this.trainer.pokemon[pokemonId])
			const where = to.area === "party" ? "party" : this.trainer.boxes[to.box]?.name
			const wasHere = to.area === "party" ? this.trainer.party.includes(pokemonId) : this.trainer.boxes[to.box]?.pokemon.includes(pokemonId)
			this.commit(movePokemon($state.snapshot(this.trainer), pokemonId, to, index, $state.snapshot(this.settings)), wasHere ? undefined : `${name} moved to ${where}.`)
		} catch (e) {
			this.notify(e instanceof Error ? e.message : String(e))
		}
	}

	addBox() {
		if (!this.trainer) return
		this.commit({ ...this.trainer, boxes: [...this.trainer.boxes, { name: `Box ${this.trainer.boxes.length + 1}`, pokemon: [] }] })
	}

	healAll() {
		if (!this.trainer) return
		const pokemon = Object.fromEntries(Object.entries(this.trainer.pokemon).map(([id, p]) => [id, heal(p)]))
		this.commit({ ...this.trainer, pokemon }, "Party healed at the Pokémon Center.")
		this.notify("Your Pokémon are fighting fit!")
	}

	// ---------- encounters ----------
	/** Stand-in for the DM console (phase 6): rolls a wild Pokémon from a biome near the party's level. */
	startWildEncounter(biome: string, level: number) {
		if (!this.data || !this.trainer) return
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
		if (!this.trainer.pokedex.seen.includes(species.id)) {
			this.trainer = { ...this.trainer, pokedex: { ...this.trainer.pokedex, seen: [...this.trainer.pokedex.seen, species.id] } }
		}
		if (lead) this.encounter.log.push(`Go! ${this.pokemonName(lead)}!`)
		this.record(`Encountered a wild ${species.name} (Lv ${wild.level}).`)
		this.persist()
	}

	private say(line: string) {
		if (this.encounter) this.encounter = { ...this.encounter, log: [...this.encounter.log, line] }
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
		this.persist()
	}

	/** The DM (or player, in demo mode) reports damage taken by the active Pokémon. */
	takeDamage(amount: number) {
		const me = this.activePokemon
		if (!me) return
		const hurt = applyDamage(me, amount)
		this.updatePokemon(hurt)
		this.say(`${this.pokemonName(me)} took ${amount} damage.`)
		if (hurt.hp.current === 0) this.say(`${this.pokemonName(me)} fainted!`)
		this.persist()
	}

	private setEnemy(p: OwnedPokemon) {
		if (!this.encounter) return
		const enemies = this.encounter.enemies.map((e, i) => i === this.encounter!.activeEnemy ? { ...e, pokemon: p } : e)
		this.encounter = { ...this.encounter, enemies }
	}

	catchDcFor(): number | null {
		const enemy = this.enemy
		const sp = enemy && this.species(enemy.speciesId)
		return enemy && sp ? catchDc(enemy, sp.sr, this.settings.edition) : null
	}

	/** Throw a ball: uses one, compares the player's real roll to the Poke5e catch DC. */
	throwBall(itemId: string, roll: number) {
		const enemy = this.enemy
		if (!this.trainer || !enemy || !this.encounter) return
		const entry = this.trainer.inventory.find((i) => i.itemId === itemId)
		if (!entry || entry.quantity < 1) return this.notify("You're out of those.")
		const inventory = this.trainer.inventory
			.map((i) => i.itemId === itemId ? { ...i, quantity: i.quantity - 1 } : i)
			.filter((i) => i.quantity > 0)
		this.trainer = { ...this.trainer, inventory }
		const dc = this.catchDcFor() ?? 99
		const ballName = this.data?.items.get(itemId)?.name ?? itemId
		if (roll >= dc) {
			const { trainer, placedIn } = addCaughtPokemon($state.snapshot(this.trainer), $state.snapshot(enemy), $state.snapshot(this.settings))
			this.say(`Gotcha! ${this.pokemonName(enemy)} was caught! (${roll} vs DC ${dc})`)
			this.say(placedIn === "party" ? `${this.pokemonName(enemy)} joined your party.` : `${this.pokemonName(enemy)} was sent to ${placedIn}.`)
			this.encounter = { ...this.encounter, outcome: "caught" }
			this.commit(trainer, `Caught ${this.pokemonName(enemy)} with a ${ballName}.`)
		} else {
			this.say(`Oh no! It broke free! (${roll} vs DC ${dc})`)
			this.persist()
		}
	}

	switchTo(pokemonId: string) {
		if (!this.encounter || !this.trainer) return
		const p = this.trainer.pokemon[pokemonId]
		if (!p || p.hp.current === 0) return this.notify("That Pokémon can't battle.")
		this.encounter = { ...this.encounter, activePokemonId: pokemonId }
		this.say(`Go! ${this.pokemonName(p)}!`)
		this.persist()
	}

	run() {
		if (!this.encounter) return
		if (this.encounter.outcome === "ongoing") this.record("Got away safely.")
		this.encounter = null
		this.persist()
	}
}

function safeRead(key: string): Saved | null {
	try {
		const raw = localStorage.getItem(key)
		return raw ? JSON.parse(raw) as Saved : null
	} catch {
		return null
	}
}

export const game = new Game()
