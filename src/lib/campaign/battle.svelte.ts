// Live battle state for the battle screen (players and DM). The server decides what each viewer may see
// (encounter_view filters opponents by the DM's "reveal" settings); every change arrives through Realtime.
import { campaignDb as db, friendlyError } from "./supabase"
import { repo } from "./repo"
import type { Attributes, KnownMove } from "./types"

export type InitiativeEntry = { pokemonId: string, trainerId: string | null, side: "player" | "enemy", total: number | null }
export type EnemyView = {
	id: string, speciesId: string, nickname: string | null, shiny: boolean, status: string[], trainerId: string | null,
	level: number | null, hp: { current: number, max: number } | { fainted: boolean }, moves: KnownMove[] | null,
	dex: number | null, caught: boolean,
	/** DM only: the opposing Pokémon's attributes (for move hints when the DM plays it) */
	attributes?: Attributes | null,
	fled?: boolean,
	/** Explore battles: the opponent's stats and moves, so the party's apps can play it */
	ai?: { level: number, attributes: Attributes, moves: KnownMove[] } | null,
}
export type AllyView = {
	trainerId: string, trainerName: string, ownerId: string | null,
	sendOut: number, available: number,
	active: { id: string, speciesId: string, nickname: string | null, shiny: boolean, level: number, hp: { current: number, max: number }, dex: number, attributes?: Attributes | null }[],
}
export type EncounterState = {
	id: string, campaign_id: string, kind: "wild" | "trainer", title: string, status: "draft" | "active" | "ended",
	biome: string | null, npc_trainer_id: string | null, participants: string[],
	reveal: { hp?: boolean, level?: boolean, moves?: boolean, dc?: boolean }, prize_money: number, log: string[],
	initiative: InitiativeEntry[], turn: number, round: number, active: Record<string, string[]>, send_out?: Record<string, number>,
	fought: string[], defeated: string[], caught: { pokemonId: string, trainerId: string }[], fled?: string[],
	/** what each Pokémon has used since its turn began */
	economy?: Record<string, Cost[]>,
	/** set for Explore battles: they run themselves (automatic dice and opponents, no DM) */
	expedition_id?: string | null,
}
/** what a move or action costs in the action economy */
export type Cost = "action" | "bonus" | "reaction"
export const COST_LABEL: Record<Cost, string> = { action: "Action", bonus: "Bonus action", reaction: "Reaction" }
/** A move's cost from its casting time ("1 action", "1 bonus action", "1 reaction", "1 action, recharge"…). */
export const costOf = (time: string | undefined): Cost => /bonus/i.test(time ?? "") ? "bonus" : /reaction/i.test(time ?? "") ? "reaction" : "action"
/** Using an item is an action unless its text says otherwise ("…may use a bonus action…", "…as a reaction…"). */
export const itemCostOf = (description: string | string[] | undefined): Cost => {
	const t = [description ?? []].flat().join(" ")
	return /bonus action/i.test(t) ? "bonus" : /\b(as a|use (a|its|their)) reaction\b/i.test(t) ? "reaction" : "action"
}

/** Poke5e (5e rules) type effectiveness: vulnerable ×2, resistant ×½, immune ×0; no ×4 or ×¼. */
export function typeMultiplier(raw: number | undefined): 0 | 0.5 | 1 | 2 {
	if (raw == null) return 1
	if (raw === 0) return 0
	return raw > 1 ? 2 : raw < 1 ? 0.5 : 1
}
/** Damage after type effectiveness (halving rounds down). */
export const effectiveDamage = (rolled: number, mult: number) => Math.max(0, Math.floor(Math.max(0, rolled) * mult))
export const effectivenessNote = (mult: number) => mult === 0 ? "It had no effect!" : mult > 1 ? "It's super effective!" : mult < 1 ? "It's not very effective…" : ""
/** Share of the damage dealt the user takes as recoil, read from the move's text ("a quarter of…", "half the…", "1/4"…). */
export function recoilFraction(description: string[] | string | undefined): number {
	const sentences = [description ?? []].flat().join(" ").replace(/\.\s+/g, ".\u0000").split("\u0000").filter((x) => /recoil/i.test(x))
	for (const t of sentences) {
		if (/\b(half|1\/2)\b/i.test(t)) return 0.5
		if (/\b(quarter|1\/4)\b/i.test(t)) return 0.25
	}
	return 0
}
export const recoilDamage = (dealt: number, fraction: number) => Math.floor(Math.max(0, dealt) * fraction)
export type BattleView = { encounter: EncounterState, npcName: string | null, npcAvatar?: string | null, enemies: EnemyView[], allies: AllyView[] }
export type CatchDcs = Record<string, { dc: number, auto: number, override: boolean }>

export const hasHp = (hp: EnemyView["hp"]): hp is { current: number, max: number } => "current" in hp
export const initiativeMod = (attrs: Pick<Attributes, "dex"> | { dex: number }) => Math.floor((attrs.dex - 10) / 2)

/** Initiative order: highest total first; Pokémon still waiting on a roll go last in listed order. */
export function initiativeOrder(entries: InitiativeEntry[]): InitiativeEntry[] {
	return entries.map((e, i) => ({ e, i })).filter(({ e }) => !!e?.pokemonId)
		.sort((a, b) => (b.e.total ?? -Infinity) - (a.e.total ?? -Infinity) || a.i - b.i)
		.map(({ e }) => e)
}

let seq = 0

class BattleState {
	campaignId = $state<string | null>(null)
	/** encounters this viewer can see that are live */
	live = $state<EncounterState[]>([])
	openId = $state<string | null>(null)
	view = $state<BattleView | null>(null)
	dcs = $state<CatchDcs>({})
	/** DM: the opposing NPC trainer's bag (for Bag in trainer battles) */
	npcBag = $state<{ itemId: string, quantity: number }[]>([])
	error = $state<string | null>(null)
	private channel: ReturnType<typeof db.channel> | null = null
	private timer: ReturnType<typeof setTimeout> | undefined

	get current(): EncounterState | null { return this.view?.encounter ?? null }

	async watch(campaignId: string) {
		if (this.campaignId === campaignId && this.channel) return
		this.stop()
		this.campaignId = campaignId
		await this.reloadLive()
		this.channel = db.channel(`battle:${campaignId}:${++seq}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "campaign_encounters", filter: `campaign_id=eq.${campaignId}` }, () => this.soon())
			.subscribe((status) => { if (status === "SUBSCRIBED") this.soon() })
	}

	stop() {
		if (this.channel) void db.removeChannel(this.channel)
		this.channel = null
	}

	private soon() {
		clearTimeout(this.timer)
		this.timer = setTimeout(() => void this.refresh(), 100)
	}

	private async reloadLive() {
		if (!this.campaignId) return
		const { data } = await db.from("campaign_encounters").select("*").eq("campaign_id", this.campaignId).eq("status", "active").order("created_at")
		this.live = (data ?? []) as EncounterState[]
	}

	async refresh() {
		await this.reloadLive()
		// Players are taken straight into their live encounter; the DM opens one explicitly.
		if (this.openId && !this.live.some((e) => e.id === this.openId) && this.view?.encounter.status !== "ended") {
			const still = await db.from("campaign_encounters").select("status").eq("id", this.openId).maybeSingle()
			if (!still.data) this.openId = null
		}
		if (!this.openId) { this.view = null; return }
		const [v, d] = await Promise.all([
			db.rpc("encounter_view", { _encounter: this.openId }),
			db.rpc("encounter_catch_dcs", { _encounter: this.openId }),
		])
		if (v.error) { this.error = friendlyError(v.error); return }
		this.view = v.data as BattleView
		this.dcs = (d.data ?? {}) as CatchDcs
		const npc = this.view.encounter.npc_trainer_id
		if (npc && this.view.enemies.some((x) => x.attributes)) {
			const bag = await db.from("campaign_inventory").select("item_id, quantity").eq("trainer_id", npc)
			this.npcBag = (bag.data ?? []).map((r) => ({ itemId: r.item_id as string, quantity: r.quantity as number }))
		} else this.npcBag = []
		this.error = null
	}

	async open(id: string | null) {
		this.openId = id
		await this.refresh()
	}

	private async call(fn: string, args: Record<string, unknown>): Promise<{ data?: unknown, error?: string }> {
		const { data, error } = await db.rpc(fn, args)
		if (error) return { error: friendlyError(error) }
		this.soon()
		return { data }
	}

	/** DM starts the battle; in a trainer battle they pick which Pokémon the NPC sends out first. */
	start(npcLeads: string[] = []) { return this.call("start_battle", { _encounter: this.openId, _npc_leads: npcLeads }) }
	/** DM: how many Pokémon a trainer has out at once */
	setSendOut(trainerId: string, count: number) { return this.call("set_send_out", { _encounter: this.openId, _trainer: trainerId, _count: count }) }
	/** DM spends PP for an opposing Pokémon. */
	spendPpFor(pokemonId: string, moveId: string) { return this.call("battle_spend_pp", { _encounter: this.openId, _pokemon: pokemonId, _move: moveId }) }
	/** Run: the DM makes a wild Pokémon flee (pokemonId); a player announces they are trying to run (trainerId). */
	runAway(who: { pokemonId: string } | { trainerId: string }) {
		return this.call("battle_run", { _encounter: this.openId, _pokemon: "pokemonId" in who ? who.pokemonId : null, _trainer: "trainerId" in who ? who.trainerId : null })
	}
	/** DM uses an item from the NPC trainer's bag on one of its Pokémon. */
	async npcUseItem(itemId: string, target: string, heal: number, cures: string[], revive: boolean) {
		const npc = this.current?.npc_trainer_id
		if (!npc) return { error: "No trainer bag in a wild battle." }
		try { await repo.useItem(npc, itemId, target, heal, cures, revive) } catch (err) { return { error: friendlyError(err as Error) } }
		this.soon()
		return {}
	}
	setInitiative(pokemonId: string, total: number | null) { return this.call("set_initiative", { _encounter: this.openId, _pokemon: pokemonId, _total: total }) }
	/** Spend an action / bonus action / reaction; the server ends the turn when nothing usable is left. */
	act(pokemonId: string, cost: Cost, hasBonus: boolean) {
		return this.call("battle_act", { _encounter: this.openId, _pokemon: pokemonId, _cost: cost, _has_bonus: hasBonus }) as Promise<{ data?: { used: Cost[], turnEnded: boolean }, error?: string }>
	}
	/** A player ends their own Pokémon's turn early. */
	endMyTurn() { return this.call("end_my_turn", { _encounter: this.openId }) }
	nextTurn(step = 1) { return this.call("next_turn", { _encounter: this.openId, _step: step }) }
	/** Send out a Pokémon: joins the battle if there is room, otherwise replaces `replace` (or the only one out). */
	switchTo(trainerId: string, pokemonId: string, replace: string | null = null) { return this.call("switch_pokemon", { _encounter: this.openId, _trainer: trainerId, _pokemon: pokemonId, _replace: replace }) }
	damage(target: string, amount: number, note?: string) { return this.call("encounter_damage", { _encounter: this.openId, _target: target, _amount: amount, _note: note ?? null }) }
	capture(trainerId: string, target: string, ball: string, roll: number) {
		return this.call("attempt_capture", { _encounter: this.openId, _trainer: trainerId, _target: target, _ball: ball, _roll: roll }) as Promise<{ data?: { caught: boolean, dc: number, placed?: string }, error?: string }>
	}
	setDc(pokemonId: string, dc: number | null) { return this.call("set_catch_dc", { _encounter: this.openId, _pokemon: pokemonId, _dc: dc }) }
	async reveal(patch: Partial<EncounterState["reveal"]>) {
		const r = { ...this.current?.reveal, ...patch }
		const { error } = await db.from("campaign_encounters").update({ reveal: r }).eq("id", this.openId!)
		this.soon()
		return error ? friendlyError(error) : null
	}
	end(awards: { trainerId: string, money: number, pokemon: { id: string, exp: number }[] }[]) {
		return this.call("end_encounter", { _encounter: this.openId, _awards: awards })
	}
	/** Explore battles: the opponent's turn, played by this app (ignored if another app already played it). */
	autoFoeTurn(round: number, turn: number, actor: string, move: string | null, hits: { target: string, amount: number, note?: string }[], note: string) {
		return this.call("auto_foe_turn", { _encounter: this.openId, _round: round, _turn: turn, _actor: actor, _move: move, _hits: hits, _note: note })
	}
	/** Explore battles end by the rules (win / lose / run from a wild battle). */
	autoEnd(run = false) {
		return this.call("auto_end", { _encounter: this.openId, _run: run }) as Promise<{ data?: { outcome: "won" | "lost" | "ran", xpEach: number, money: number } | null, error?: string }>
	}
	/** Spending PP on your own Pokémon uses the normal player-editable update. */
	async spendPp(pokemon: Parameters<typeof repo.updatePokemon>[0]) { await repo.updatePokemon(pokemon) }
}

export const battle = new BattleState()
