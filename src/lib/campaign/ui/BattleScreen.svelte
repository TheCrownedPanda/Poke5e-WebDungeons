<script lang="ts">
	// Pokémon-games-style battle screen, live for every participant. Players roll at the table and type totals;
	// the app shows modifiers and hints but never does the player's maths. The DM gets the controls.
	// Explore battles (expedition_id set) run themselves instead: every roll is automatic (tools/autoBattle.ts), the
	// opponents take their own turns (played by the first party member's app to get there) and the battle ends and
	// pays out by the rules.
	import { defensiveMultipliers } from "@auroratide/pokemon-types"
	import { battle, costOf, COST_LABEL, effectiveDamage, effectivenessNote, hasHp, initiativeMod, initiativeOrder, itemCostOf, recoilDamage, recoilFraction, typeMultiplier, type Cost, type EnemyView } from "../battle.svelte"
	import type { MoveData } from "../gameData"
	import type { Attributes, KnownMove, OwnedPokemon } from "../types"
	import { captureRoll, chooseFoeAction, resolveMove, type Fighter } from "../tools/autoBattle"
	import { game } from "../store.svelte"
	import { popup } from "../popup.svelte"
	import { spriteOf } from "../gameData"
	import { moveSummary } from "../rules"
	import { itemEffect } from "../items"
	import HpBar from "./HpBar.svelte"
	import { typeColor } from "./types"
	import BattleAwards from "./BattleAwards.svelte"

	type Menu = "main" | "fight" | "bag" | "pokemon" | "run"
	let menu = $state<Menu>("main")
	let targetId = $state<string | null>(null)
	let pendingMove = $state<string | null>(null)
	let amount = $state<number | null>(null)
	let initTotal = $state<number | null>(null)
	let error = $state<string | null>(null)
	let busy = $state(false)
	let awardsOpen = $state(false)
	// capture sequence: aim → (throw anim) → roll → (shake anim) → caught | broke
	let capture = $state<{ ball: string, target: string, stage: "throw" | "roll" | "shake" | "caught" | "broke", roll: number | null, dc?: number, placed?: string } | null>(null)
	// DM inputs
	let hpInput = $state<Record<string, number | null>>({})

	let v = $derived(battle.view)
	let e = $derived(v?.encounter)
	let isDm = $derived(game.isDm)
	/** a player watching someone else's battle (read-only) */
	let spectating = $derived(!isDm && !!game.trainer && !!e && !e.participants.includes(game.trainer.id))
	let myTrainer = $derived(isDm || spectating ? null : game.trainer)
	/** the player's Pokémon out right now (the DM decides how many each trainer sends out) */
	let myActiveIds = $derived(myTrainer && e ? e.active[myTrainer.id] ?? [] : [])
	let mySendOut = $derived(v?.allies.find((a) => a.trainerId === myTrainer?.id)?.sendOut ?? 1)
	let myActingId = $state<string | null>(null)
	let order = $derived(e ? initiativeOrder(e.initiative) : [])
	let currentEntry = $derived(order[e?.turn ?? 0])
	/** which of my Pokémon out is acting: the one I picked, else the one whose turn it is, else the first standing */
	let myActiveId = $derived(
		myActiveIds.find((id) => id === myActingId)
		?? myActiveIds.find((id) => id === currentEntry?.pokemonId)
		?? myActiveIds.find((id) => (myTrainer?.pokemon[id]?.hp.current ?? 0) > 0)
		?? myActiveIds[0])
	let me = $derived(myActiveId && myTrainer ? myTrainer.pokemon[myActiveId] : undefined)
	let myOut = $derived(myActiveIds.flatMap((id) => myTrainer?.pokemon[id] ? [myTrainer.pokemon[id]] : []))
	/** an NPC trainer's Pokémon still in its Poké Ball (players don't see these; the DM sees them dimmed) */
	const alive = (x: EnemyView) => hasHp(x.hp) ? x.hp.current > 0 : !x.hp.fainted
	/** Pokémon armour class (from its species): the DM only */
	const acOf = (speciesId: string) => isDm ? game.species(speciesId)?.ac : undefined
	/** a player knows a species' type once it is registered seen or caught (not during the first encounter with it) */
	const knowsType = (speciesId: string) => isDm || !!game.trainer?.pokedex.seen.includes(speciesId) || !!game.trainer?.pokedex.caught.includes(speciesId)

	// ---- action economy: each Pokémon has an action, a bonus action and a reaction per turn
	const usedOf = (id: string | undefined): Cost[] => (id && e?.economy?.[id]) || []
	const moveCost = (moveId: string): Cost => costOf(game.data?.moves.get(moveId)?.time)
	/** can it still use a bonus-action move after spending `cost`? (decides whether its turn ends by itself) */
	const bonusLeftAfter = (id: string, moves: KnownMove[], cost: Cost) => {
		if (cost === "bonus" || usedOf(id).includes("bonus")) return false
		return moves.some((km) => { const mv = game.data?.moves.get(km.moveId); return !!mv && moveCost(km.moveId) === "bonus" && km.ppUsed < mv.pp })
	}
	/** spend before acting; false (with the error shown) if it has none of that left */
	const spend = async (id: string, moves: KnownMove[], cost: Cost) => run(battle.act(id, cost, bonusLeftAfter(id, moves, cost)))
	const inReserve = (x: EnemyView) => !!e?.npc_trainer_id && x.trainerId === e.npc_trainer_id && !(e.active[e.npc_trainer_id] ?? []).includes(x.id)
	let enemies = $derived((v?.enemies ?? []).filter((x) => !x.caught && !x.fled && !inReserve(x)))
	/** on the field: knocked-out, caught and fled Pokémon leave it (for everyone); the DM also sees the NPC's reserve */
	let fieldEnemies = $derived((v?.enemies ?? []).filter((x) => !x.caught && !x.fled && alive(x) && (isDm || !inReserve(x))))
	let target = $derived(enemies.find((x) => x.id === targetId) ?? enemies.find((x) => !hasHp(x.hp) ? !x.hp.fainted : x.hp.current > 0) ?? enemies[0])
	let balls = $derived((game.trainer?.inventory ?? []).filter((i) => itemEffect(game.data?.items.get(i.itemId)).isBall))
	let medicine = $derived((game.trainer?.inventory ?? []).filter((i) => itemEffect(game.data?.items.get(i.itemId)).targetsPokemon))
	/** my Pokémon still waiting on an initiative total */
	let needInit = $derived(!isDm && e && e.round > 0 ? e.initiative.filter((x) => x.side === "player" && x.trainerId === myTrainer?.id && x.total == null) : [])
	let log = $derived((e?.log ?? []).slice(-4))
	let started = $derived(!!e && e.round > 0)
	/** healthy party Pokémon not already out */
	let bench = $derived(game.party.filter((p) => p.hp.current > 0 && !myActiveIds.includes(p.id)))
	/** players choose who to throw out: at the start (as many as the DM allows), and when one of theirs faints */
	let chooseLead = $derived(!isDm && started && e?.status === "active" && !!myTrainer && myActiveIds.length < mySendOut && bench.length > 0)
	let faintedOut = $derived(myOut.find((p) => p.hp.current === 0))
	let mustSwitch = $derived(!isDm && started && e?.status === "active" && !!faintedOut && bench.length > 0)

	// ---- the DM plays the opposing side with the same menu
	let actingId = $state<string | null>(null)
	let allyTargetId = $state<string | null>(null)
	let dmItem = $state<{ itemId: string, target: string, heal: number | null } | null>(null)
	let npcId = $derived(e?.npc_trainer_id ?? null)
	let npcActiveIds = $derived(npcId && e ? e.active[npcId] ?? [] : [])
	let npcSendOut = $derived(npcId && e ? e.send_out?.[npcId] ?? 1 : 1)
	let npcParty = $derived((v?.enemies ?? []).filter((x) => npcId && x.trainerId === npcId))
	/** DM's picks for the NPC's opening Pokémon (in order), before the battle starts */
	let npcPicks = $state<string[]>([])
	/** opposing Pokémon the DM can act with: the NPC's Pokémon out, or every wild Pokémon still in the fight */
	let actors = $derived(npcId ? enemies.filter((x) => npcActiveIds.includes(x.id)) : enemies.filter(alive))
	/** trainers in the battle, for the DM's "how many out at once" controls */
	let sendOutRows = $derived([
		...(npcId ? [{ id: npcId, name: v?.npcName ?? "Opponent", n: npcSendOut }] : []),
		...(v?.allies ?? []).map((a) => ({ id: a.trainerId, name: a.trainerName, n: a.sendOut })),
	])
	let currentEnemy = $derived(currentEntry?.side === "enemy" ? actors.find((x) => x.id === currentEntry.pokemonId) : undefined)
	let acting = $derived(actors.find((x) => x.id === actingId) ?? currentEnemy ?? actors[0])
	let actingMon = $derived(acting ? {
		attributes: acting.attributes ?? { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, level: acting.level ?? 1, moves: acting.moves ?? [],
	} as unknown as OwnedPokemon : undefined)
	let allyTargets = $derived((v?.allies ?? []).flatMap((a) => a.active.map((p) => ({ ...p, trainerName: a.trainerName }))))
	let allyTarget = $derived(allyTargets.find((a) => a.id === allyTargetId) ?? allyTargets.find((a) => a.hp.current > 0) ?? allyTargets[0])
	let waitingOn = $derived((v?.allies ?? []).filter((a) => a.active.length < a.sendOut && a.available > 0).map((a) => a.trainerName))
	let npcMedicine = $derived(battle.npcBag.filter((i) => itemEffect(game.data?.items.get(i.itemId)).targetsPokemon))
	// a new turn hands control to whoever's turn it is
	$effect(() => { void e?.turn; void e?.round; actingId = null; myActingId = null })

	const nameOf = (p: { nickname: string | null, speciesId: string }) => p.nickname || game.species(p.speciesId)?.name || p.speciesId
	const allyMon = (id: string) => v?.allies.flatMap((a) => a.active).find((p) => p.id === id)
	const entryName = (en: { pokemonId: string, side: string }) => {
		const enemy = v?.enemies.find((x) => x.id === en.pokemonId)
		if (enemy) return nameOf(enemy)
		const ally = allyMon(en.pokemonId)
		if (ally) return nameOf(ally)
		return "…"
	}
	const entrySprite = (en: { pokemonId: string }) => {
		const enemy = v?.enemies.find((x) => x.id === en.pokemonId)
		const ally = allyMon(en.pokemonId)
		const p = enemy ?? ally
		return p ? spriteOf(game.species(p.speciesId), p.shiny) : "/missingno.png"
	}
	/** Poke5e: vulnerable ×2, resistant ×½, immune, no double weakness (5e rules). The player applies it. */
	/** ×2 / ×½ / ×0 for a damaging move against a species (1 for status moves or unknown species) */
	const multOf = (mv: MoveData | undefined, speciesId: string | undefined): number => {
		const types = speciesId ? game.species(speciesId)?.type ?? [] : []
		if (!mv?.damage || !types.length) return 1
		return typeMultiplier(defensiveMultipliers(types as Parameters<typeof defensiveMultipliers>[0])[mv.type as keyof ReturnType<typeof defensiveMultipliers>])
	}
	/** what the prompt says about type effectiveness (it is applied automatically either way) */
	const effectiveness = (mv: MoveData, foe: { speciesId: string } | undefined) => {
		if (!mv.damage) return null
		if (foe && !knowsType(foe.speciesId)) return { label: "Type unknown: first time meeting this Pokémon. Effectiveness is applied for you.", tone: "unknown" }
		const m = multOf(mv, foe?.speciesId)
		if (m === 0) return { label: "Immune: it will take no damage", tone: "immune" }
		if (m > 1) return { label: "Vulnerable: damage is doubled for you", tone: "super" }
		if (m < 1) return { label: "Resistant: damage is halved for you", tone: "weak" }
		return null
	}
	/** Applies a hit: type effectiveness on the rolled damage, then any recoil to the attacker (from the move's text). */
	const resolveHit = async (attacker: { id: string, name: string }, mv: MoveData | undefined, moveId: string, rolled: number, foe: { id: string, speciesId: string }) => {
		const mult = multOf(mv, foe.speciesId)
		const dealt = effectiveDamage(rolled, mult)
		const said = rolled > 0 ? effectivenessNote(mult) : ""
		if (!await run(battle.damage(foe.id, dealt, `${attacker.name} used ${mv?.name ?? moveId}!${said ? ` ${said}` : ""}`))) return false
		const recoil = recoilDamage(dealt, recoilFraction(mv?.description))
		if (recoil > 0) await run(battle.damage(attacker.id, recoil, `${attacker.name} is hit with recoil!`))
		return true
	}

	const run = async (p: Promise<{ error?: string }>) => {
		busy = true
		error = (await p).error ?? null
		busy = false
		return !error
	}
	const submitInit = async (pokemonId: string) => {
		if (initTotal == null) return
		if (await run(battle.setInitiative(pokemonId, initTotal))) initTotal = null
	}
	const useMove = async () => {
		if (!me || !pendingMove || !target || amount == null) return
		if (!await spend(me.id, me.moves, moveCost(pendingMove))) return
		const mv = game.data?.moves.get(pendingMove)
		const known = me.moves.find((m) => m.moveId === pendingMove)
		if (mv && known && known.ppUsed < mv.pp) game.updatePokemon({ ...me, moves: me.moves.map((m) => m.moveId === pendingMove ? { ...m, ppUsed: m.ppUsed + 1 } : m) })
		if (await resolveHit({ id: me.id, name: game.pokemonName(me) }, mv, pendingMove, amount, target)) {
			pendingMove = null; amount = null; menu = "main"
		}
	}
	const throwBall = (ball: string) => {
		if (!target) return
		capture = { ball, target: target.id, stage: "throw", roll: null }
		setTimeout(() => {
			if (capture?.stage !== "throw") return
			capture = { ...capture, stage: "roll", roll: auto && game.trainer ? captureRoll(game.trainer.level) : null }
			if (auto) setTimeout(() => void submitCapture(), 900)
		}, 1100)
	}
	const submitCapture = async () => {
		if (!capture || capture.roll == null || !game.trainer) return
		if (me && !await spend(me.id, me.moves, "action")) { capture = null; return }
		const c = capture
		capture = { ...c, stage: "shake" }
		const r = await battle.capture(game.trainer.id, c.target, c.ball, c.roll!)
		if (r.error) { error = r.error; capture = null; return }
		// let the three shakes play before revealing the result
		setTimeout(() => {
			capture = { ...c, stage: r.data!.caught ? "caught" : "broke", dc: r.data!.dc, placed: r.data!.placed }
			if (r.data!.caught) void game.refresh()
		}, 2400)
	}
	/** send out `id`: fills an empty spot if there is one, otherwise swaps out `replace` */
	const switchTo = async (id: string, replace: string | null) => {
		if (!myTrainer) return
		if (await run(battle.switchTo(myTrainer.id, id, replace))) menu = "main"
	}
	const npcSwitch = async (id: string) => {
		if (!npcId) return
		const replace = npcActiveIds.length < npcSendOut ? null : acting?.id ?? null
		if (await run(battle.switchTo(npcId, id, replace))) menu = "main"
	}
	const togglePick = (id: string) => {
		npcPicks = npcPicks.includes(id) ? npcPicks.filter((x) => x !== id) : [...npcPicks, id].slice(-npcSendOut)
	}
	const dmUseMove = async () => {
		if (!acting || !pendingMove || !allyTarget || amount == null) return
		if (!await spend(acting.id, acting.moves ?? [], moveCost(pendingMove))) return
		const mv = game.data?.moves.get(pendingMove)
		await battle.spendPpFor(acting.id, pendingMove)
		if (await resolveHit({ id: acting.id, name: nameOf(acting) }, mv, pendingMove, amount, allyTarget)) {
			pendingMove = null; amount = null; menu = "main"
		}
	}
	const dmUseItem = async () => {
		if (!dmItem) return
		const it = game.data?.items.get(dmItem.itemId)
		if (acting && !await spend(acting.id, acting.moves ?? [], itemCostOf(it?.description))) return
		const fx = itemEffect(it)
		const t = npcParty.find((x) => x.id === dmItem!.target)
		const amt = fx.healFixed === "full" ? (t && hasHp(t.hp) ? t.hp.max : 999) : fx.healFixed ?? (fx.healDice ? dmItem.heal ?? 0 : 0)
		if (await run(battle.npcUseItem(dmItem.itemId, dmItem.target, amt, fx.cures === "all" ? ["*"] : fx.cures, fx.revive))) { dmItem = null; menu = "main" }
	}
	const runAway = async () => {
		if (auto && !isDm) {
			if (e?.kind !== "wild") { game.notify("There's no running from a trainer battle!"); return }
			await run(battle.autoEnd(true))
			return
		}
		if (isDm) {
			if (acting && !npcId && await run(battle.runAway({ pokemonId: acting.id }))) menu = "main"
		} else if (myTrainer && await run(battle.runAway({ trainerId: myTrainer.id }))) {
			game.notify(e?.kind === "trainer" ? "There's no running from a trainer battle!" : "Your DM decides whether you get away.")
		}
	}
	// ---- Explore battles: automatic dice and opponents
	let auto = $derived(!!e?.expedition_id)
	const fighterOf = (speciesId: string, level: number, attributes: Attributes | null | undefined): Fighter => {
		const sp = game.species(speciesId)
		return { level, attributes: attributes ?? sp?.attributes ?? { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, types: sp?.type ?? [], ac: sp?.ac ?? 10 }
	}
	const sayResult = (who: string, mvName: string, res: ReturnType<typeof resolveMove>) =>
		[`${who} used ${mvName}!`, res.text, res.hit ? "" : "It missed!", res.crit ? "A critical hit!" : "", res.hit ? effectivenessNote(res.mult) : ""].filter(Boolean).join(" ")
	/** a player's move in an Explore battle: the app rolls it */
	const autoMove = async () => {
		if (!me || !pendingMove || !target) return
		const mv = game.data?.moves.get(pendingMove)
		if (!mv) return
		if (!await spend(me.id, me.moves, moveCost(pendingMove))) return
		const known = me.moves.find((m) => m.moveId === pendingMove)
		if (known && known.ppUsed < mv.pp) game.updatePokemon({ ...me, moves: me.moves.map((m) => m.moveId === pendingMove ? { ...m, ppUsed: m.ppUsed + 1 } : m) })
		const res = resolveMove(mv, fighterOf(me.speciesId, me.level, me.attributes), fighterOf(target.speciesId, target.ai?.level ?? target.level ?? 1, target.ai?.attributes))
		const name = game.pokemonName(me)
		if (await run(battle.damage(target.id, res.damage, sayResult(name, mv.name, res)))) {
			if (res.recoil > 0) await run(battle.damage(me.id, res.recoil, `${name} is hit with recoil!`))
			pendingMove = null; amount = null; menu = "main"
		}
	}
	/** the opponent's turn (whichever party member's app gets there first plays it) */
	let foeKey = ""
	const playFoe = async (round: number, turn: number, actorId: string) => {
		const foe = v?.enemies.find((x) => x.id === actorId)
		if (!foe?.ai) return
		const name = foe.trainerId ? nameOf(foe) : `The wild ${nameOf(foe)}`
		const user = fighterOf(foe.speciesId, foe.ai.level, foe.ai.attributes)
		const targets = allyTargets.filter((a) => a.hp.current > 0).map((a) => ({ id: a.id, name: nameOf(a), hp: a.hp.current, maxHp: a.hp.max, fighter: fighterOf(a.speciesId, a.level, a.attributes) }))
		const choice = chooseFoeAction(foe.ai.moves, (id) => game.data?.moves.get(id), user, targets)
		let r
		if (!choice) r = await battle.autoFoeTurn(round, turn, actorId, null, [], `${name} is watching you closely.`)
		else {
			const t = targets.find((x) => x.id === choice.targetId)!
			const res = resolveMove(choice.move, user, t.fighter)
			const hits: { target: string, amount: number, note?: string }[] = res.hit && choice.move.damage ? [{ target: t.id, amount: res.damage }] : []
			if (res.recoil > 0) hits.push({ target: foe.id, amount: res.recoil, note: `${nameOf(foe)} is hit with recoil!` })
			const said = sayResult(name, choice.move.name, res) + (res.hit && !choice.move.damage ? ` ${t.name} is affected!` : "")
			r = await battle.autoFoeTurn(round, turn, actorId, choice.moveId, hits, said)
		}
		if (r.error) { foeKey = ""; error = r.error }
	}
	$effect(() => {
		if (!auto || !e || e.status !== "active" || !started || spectating || isDm || !myTrainer) return
		const cur = currentEntry
		if (!cur || cur.side !== "enemy" || waitingOn.length) return
		const key = `${e.id}:${e.round}:${e.turn}:${cur.pokemonId}`
		if (foeKey === key) return
		const round = e.round, turn = e.turn
		const timer = setTimeout(() => { foeKey = key; void playFoe(round, turn, cur.pokemonId) }, 900 + Math.random() * 700)
		return () => clearTimeout(timer)
	})
	/** win / lose: the battle ends by itself (the server checks it really is over) */
	let endKey = ""
	$effect(() => {
		if (!auto || !e || e.status !== "active" || !started || spectating || isDm || !myTrainer) return
		const foesLeft = (v?.enemies ?? []).some((x) => !x.caught && !x.fled && alive(x))
		const alliesLeft = (v?.allies ?? []).some((a) => a.available > 0 || a.active.some((p) => p.hp.current > 0))
		if ((foesLeft && alliesLeft) || endKey === e.id || capture) return
		const id = e.id
		const timer = setTimeout(async () => { endKey = id; const r = await battle.autoEnd(false); if (r.error) endKey = "" }, 1200)
		return () => clearTimeout(timer)
	})

	const dmHp = async (id: string, heal: boolean) => {
		const n = hpInput[id]
		if (!n) return
		if (await run(battle.damage(id, heal ? -n : n))) hpInput[id] = null
	}
</script>

{#snippet pips(id: string)}
	<p class="pips" aria-label="Actions left this turn">
		{#each ["action", "bonus", "reaction"] as const as c (c)}
			<span class="pip {c}" class:spent={usedOf(id).includes(c)}>{COST_LABEL[c]}</span>
		{/each}
	</p>
{/snippet}

{#snippet moveText(mv: { time: string, range: string, duration: string, description: string[] })}
	<div class="mvtext">
		<p class="px mvfacts">{mv.time} · {mv.range} · {mv.duration}</p>
		{#each mv.description as para, i (i)}<p>{para}</p>{/each}
	</div>
{/snippet}

{#if v && e}
<section class="battle" aria-label="Battle">
	<header class="strip">
		<div class="title">
			<b>{e.title}</b>
			{#if e.round > 0}<span class="px round">Round {e.round}</span>{/if}
			{#if auto}<span class="px autotag" title="Explore battle: the dice and the opponents are automatic">🎲 Auto</span>{/if}
			{#if e.status === "ended"}<span class="px over">Battle over</span>{/if}
		</div>
		{#if e.initiative.length}
			<ol class="init" aria-label="Initiative order">
				{#each order as en (en.pokemonId)}
					<li class:now={en === currentEntry && e.status === "active"} class:enemy={en.side === "enemy"}>
						<img class="sprite" src={entrySprite(en)} alt="" width="32" height="32" />
						<span class="nm">{entryName(en)}</span>
						{#if isDm}
							<input class="tot" type="number" value={en.total ?? ""} placeholder="?" aria-label="Initiative total"
								onchange={(ev) => { if (ev.currentTarget.value !== "") battle.setInitiative(en.pokemonId, Number(ev.currentTarget.value)) }} />
						{:else}
							<span class="px tot">{en.total ?? "?"}</span>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
		{#if isDm && e.status === "active"}
			<div class="dmrow">
				{#if started}
					<button class="btn ghost sm" onclick={() => battle.nextTurn(-1)}>◀ Prev</button>
					<button class="btn gold sm" onclick={() => battle.nextTurn(1)}>Next turn ▶</button>
				{/if}
				<span class="reveal px">Out at once:
					{#each sendOutRows as r (r.id)}
						<label>{r.name}
							<select value={r.n} aria-label="How many Pokémon {r.name} sends out" onchange={(ev) => run(battle.setSendOut(r.id, Number(ev.currentTarget.value)))}>
								{#each [1, 2, 3, 4, 5, 6] as n (n)}<option value={n}>{n}</option>{/each}
							</select>
						</label>
					{/each}
				</span>
				<span class="reveal px">Show players:
					{#each [["hp", "HP"], ["level", "Level"], ["moves", "Moves"]] as const as [k, label] (k)}
						<label><input type="checkbox" checked={e.reveal[k] ?? (k === "hp" || k === "level")} onchange={(ev) => battle.reveal({ [k]: ev.currentTarget.checked })} /> {label}</label>
					{/each}
				</span>
				<button class="btn mint sm" onclick={() => awardsOpen = true}>End battle…</button>
			</div>
		{/if}
	</header>

	<div class="field" data-biome={e.biome ?? "field"}>
		<div class="enemies">
			{#if v.npcName}<p class="npc px">{#if v.npcAvatar}<img class="npcimg" src="/assets/trainers/{v.npcAvatar}.png" alt="" width="96" height="96" />{/if}{v.npcName}</p>{/if}
			{#each fieldEnemies as x (x.id)}
				<button class="foe" class:selected={target?.id === x.id} class:reserve={inReserve(x)} class:gone={x.caught || x.fled || (hasHp(x.hp) ? x.hp.current === 0 : x.hp.fainted)} class:acting={isDm && acting?.id === x.id} onclick={() => isDm ? (actingId = x.id) : (targetId = x.id)} aria-label="Target {nameOf(x)}">
					<span class="hud">
						<span class="row"><b>{nameOf(x)}{x.shiny ? " ✨" : ""}</b><span class="px lv">{x.level != null ? `Lv${x.level}` : "Lv?"}{#if acOf(x.speciesId)} · AC{acOf(x.speciesId)}{/if}</span></span>
						{#if hasHp(x.hp)}<HpBar current={x.hp.current} max={x.hp.max} showNumbers={isDm} />{:else}<HpBar current={x.hp.fainted ? 0 : 1} max={1} hidden={!x.hp.fainted} showNumbers={false} />{/if}
						{#if x.status.length}<span class="status px">{x.status.join(" ")}</span>{/if}
						{#if x.caught}<span class="px caught">Caught!</span>{/if}{#if x.fled}<span class="px caught">Fled</span>{/if}{#if inReserve(x) && !x.caught}<span class="px who">In reserve</span>{/if}
						{#if battle.dcs[x.id] && !x.trainerId && !x.caught}<span class="px dc">Catch DC {battle.dcs[x.id].dc}</span>{/if}
					</span>
					<span class="mon" class:absorbed={capture && capture.target === x.id && capture.stage !== "broke"}>
						<span class="platform"></span>
						<img class="sprite" src={spriteOf(game.species(x.speciesId), x.shiny)} alt="" width="96" height="96" />
					</span>
					{#if capture && capture.target === x.id}
						<span class="ball {capture.stage}" aria-hidden="true"></span>
					{/if}
				</button>
				{#if isDm}
					<div class="dmfoe">
						<input type="number" min="1" placeholder="HP ±" bind:value={hpInput[x.id]} aria-label="Amount" />
						<button class="btn ghost xs" onclick={() => dmHp(x.id, false)}>Dmg</button>
						<button class="btn ghost xs" onclick={() => dmHp(x.id, true)}>Heal</button>
						{#if !x.trainerId && battle.dcs[x.id]}
							<label class="px">DC <input type="number" min="1" value={battle.dcs[x.id].dc} onchange={(ev) => battle.setDc(x.id, ev.currentTarget.value === "" ? null : Number(ev.currentTarget.value))} /></label>
							{#if battle.dcs[x.id].override}<button class="btn ghost xs" title="Back to the 2024 formula ({battle.dcs[x.id].auto})" onclick={() => battle.setDc(x.id, null)}>Auto</button>{/if}
						{/if}
					</div>
				{/if}
			{/each}
		</div>

		<div class="allies">
			{#each v.allies as a (a.trainerId)}
				{#each a.active as p (p.id)}
					<div class="ally" class:mine={a.trainerId === myTrainer?.id} class:multi={a.active.length > 1} class:actingme={a.trainerId === myTrainer?.id && p.id === myActiveId && a.active.length > 1}>
						<button class="mon back" disabled={a.trainerId !== myTrainer?.id} onclick={() => myActingId = p.id} aria-label="Act with {nameOf(p)}"><span class="platform"></span><img class="sprite" src={spriteOf(game.species(p.speciesId), p.shiny)} alt="" width="96" height="96" /></button>
						<span class="hud">
							<span class="row"><b>{nameOf(p)}</b><span class="px lv">Lv{p.level}{#if acOf(p.speciesId)} · AC{acOf(p.speciesId)}{/if}</span></span>
							<HpBar current={p.hp.current} max={p.hp.max} />
							<span class="px who">{a.trainerName}</span>
						</span>
						{#if isDm}
							<div class="dmfoe">
								<input type="number" min="1" placeholder="HP ±" bind:value={hpInput[p.id]} aria-label="Amount" />
								<button class="btn ghost xs" onclick={() => dmHp(p.id, false)}>Dmg</button>
								<button class="btn ghost xs" onclick={() => dmHp(p.id, true)}>Heal</button>
							</div>
						{/if}
					</div>
				{/each}
			{/each}
		</div>
	</div>

	<div class="console">
		<div class="log" aria-live="polite">{#each log as line, i (e.log.length - log.length + i)}<p>{line}</p>{/each}</div>

		<div class="commands">
			{#if error}<p class="err">{error}</p>{/if}
			{#if e.status !== "active"}
				<p class="muted">The battle is over.</p>
				{#if !isDm}<button class="btn sky" onclick={() => battle.open(null)}>{spectating ? "Stop watching" : "Continue"}</button>{/if}
			{:else if spectating}
				<p class="muted">👁 You're watching this battle.</p>
				<button class="btn ghost" onclick={() => battle.open(null)}>Stop watching</button>
			{:else if isDm && !started}
				{#if npcId}
					<p><b>Which Pokémon does {v.npcName ?? "the trainer"} send out?</b></p>
					<label class="howmany">How many at once
						<select value={npcSendOut} onchange={(ev) => { npcPicks = npcPicks.slice(0, Number(ev.currentTarget.value)); run(battle.setSendOut(npcId!, Number(ev.currentTarget.value))) }}>
							{#each [1, 2, 3, 4, 5, 6] as n (n)}<option value={n}>{n}</option>{/each}
						</select>
					</label>
					<div class="grid2">
						{#each npcParty.filter(alive) as x (x.id)}
							<button class="btn choose" class:on={npcPicks.includes(x.id)} aria-pressed={npcPicks.includes(x.id)} disabled={busy} onclick={() => togglePick(x.id)}>
								<img class="sprite" src={spriteOf(game.species(x.speciesId), x.shiny)} alt="" width="40" height="40" />{nameOf(x)} <small>Lv{x.level}</small>
								{#if npcPicks.includes(x.id)}<small class="px pick">{npcPicks.indexOf(x.id) + 1}</small>{/if}
							</button>
						{/each}
					</div>
					<p class="muted">Picked {npcPicks.length} of {npcSendOut}{npcPicks.length < npcSendOut ? "; the rest come from their party order" : ""}.</p>
				{/if}
				<button class="btn red" disabled={busy} onclick={() => run(battle.start(npcPicks))}>Start battle</button>
				<p class="muted">Each player then chooses which Pokémon to throw out (set how many each player sends out above).</p>
			{:else if isDm}
				{#if waitingOn.length}<p class="muted">Waiting for {waitingOn.join(", ")} to choose a Pokémon…</p>{/if}
				{#if pendingMove && acting && actingMon}
					{@const mv = game.data?.moves.get(pendingMove)}
					{#if mv}
						{@const s = moveSummary(mv, actingMon)}
						{@const eff = effectiveness(mv, allyTarget)}
						<form class="prompt" onsubmit={(ev) => { ev.preventDefault(); dmUseMove() }}>
							<p><b>{nameOf(acting)}: {mv.name}</b> <button type="button" class="linkish" onclick={() => popup.open({ kind: "move", id: mv.id })}>Details</button></p>
							<div class="chips">
								{#each allyTargets as a (a.id)}
									<button type="button" class="chip-btn" class:on={allyTarget?.id === a.id} onclick={() => allyTargetId = a.id}>{nameOf(a)} <small>({a.trainerName})</small></button>
								{/each}
							</div>
							<p class="mod">{#if s.toHit != null}To hit: <b>+{s.toHit}</b>{/if}{#if s.saveDc != null}Save: <b>DC {s.saveDc} {s.saveAttribute?.toUpperCase()}</b>{/if}{#if s.damage} · Damage: <b>{s.damage}</b>{/if}</p>
							{@render moveText(mv)}
							{#if eff}<p class="eff {eff.tone}">{eff.label}</p>{/if}
							<label>Damage rolled against {allyTarget ? nameOf(allyTarget) : "?"}{#if allyTarget && acOf(allyTarget.speciesId)} (AC {acOf(allyTarget.speciesId)}){/if} (0 for a miss)
								<!-- svelte-ignore a11y_autofocus -->
								<input type="number" min="0" inputmode="numeric" bind:value={amount} required autofocus />
							</label>
							{#if amount != null && amount > 0 && allyTarget && (isDm || knowsType(allyTarget.speciesId))}
								{@const dealt = effectiveDamage(amount, multOf(mv, allyTarget.speciesId))}
								{@const rec = recoilDamage(dealt, recoilFraction(mv.description))}
								<p class="mod">{nameOf(allyTarget)} takes <b>{dealt}</b>{#if rec > 0 && acting} · recoil: <b>{rec}</b> to {nameOf(acting)}{/if}</p>
							{:else if amount != null && amount > 0 && recoilFraction(mv.description) > 0}
								<p class="mod">Recoil is applied for you.</p>
							{/if}
							<div class="pair"><button type="button" class="btn ghost" onclick={() => { pendingMove = null; amount = null }}>Back</button><button class="btn mint" disabled={busy || amount == null || !allyTarget}>OK</button></div>
						</form>
					{/if}
				{:else if dmItem}
					{@const it = game.data?.items.get(dmItem.itemId)}
					{@const fx = itemEffect(it)}
					<form class="prompt" onsubmit={(ev) => { ev.preventDefault(); dmUseItem() }}>
						<p><b>{v.npcName} used {it?.name}!</b></p>
						<label>On
							<select bind:value={dmItem.target}>
								{#each npcParty as x (x.id)}<option value={x.id}>{nameOf(x)}{hasHp(x.hp) ? ` (${x.hp.current}/${x.hp.max})` : ""}</option>{/each}
							</select>
						</label>
						{#if fx.healDice && fx.healFixed == null}
							<label>HP restored (roll {fx.healDice} at the table)
								<input type="number" min="0" inputmode="numeric" bind:value={dmItem.heal} required />
							</label>
						{/if}
						<div class="pair"><button type="button" class="btn ghost" onclick={() => dmItem = null}>Back</button><button class="btn mint" disabled={busy}>Use</button></div>
					</form>
				{:else if menu === "main"}
					{#if acting}
						{#if currentEnemy}<p class="yourturn px">Opponent's turn!</p>{/if}
						{#if actors.length > 1}
							<div class="chips" aria-label="Which Pokémon acts">
								{#each actors as x (x.id)}<button class="chip-btn" class:on={acting.id === x.id} onclick={() => actingId = x.id}>{nameOf(x)}</button>{/each}
							</div>
						{/if}
						<p class="acting">What will <b>{nameOf(acting)}</b> do?</p>
						{@render pips(acting.id)}
					{:else}
						<p class="muted">No opposing Pokémon can act{npcId ? " until the trainer sends one out" : ""}.</p>
					{/if}
					<div class="grid2">
						<button class="btn red" disabled={!acting || !alive(acting)} onclick={() => menu = "fight"}>Fight</button>
						<button class="btn gold" onclick={() => menu = "bag"}>Bag</button>
						<button class="btn mint" onclick={() => menu = "pokemon"}>Pokémon</button>
						<button class="btn sky" onclick={() => menu = "run"}>Run</button>
					</div>
				{:else if menu === "fight" && acting && actingMon}
					<div class="grid2">
						{#each acting.moves ?? [] as km (km.moveId)}
							{@const mv = game.data?.moves.get(km.moveId)}
							{#if mv}
								{@const s = moveSummary(mv, actingMon)}
								{@const c = moveCost(mv.id)}
								<span class="mvwrap"><button class="btn move" style:--type={typeColor(mv.type)} disabled={s.ppLeft <= 0 || usedOf(acting.id).includes(c)} onclick={() => pendingMove = mv.id}>
									<span class="mv">{mv.name}</span>
									<span class="meta">{#if s.toHit != null}+{s.toHit}{:else if s.saveDc != null}DC{s.saveDc}{/if}{#if s.damage} · {s.damage}{/if}</span>
									<span class="pp px">PP {s.ppLeft}/{mv.pp} · <span class="cost {c}">{COST_LABEL[c]}</span></span>
								</button><button class="mvinfo" onclick={() => popup.open({ kind: "move", id: mv.id })} aria-label="{mv.name} details" title="Move details">?</button></span>
							{/if}
						{/each}
						{#if !(acting.moves ?? []).length}<p class="muted">{nameOf(acting)} knows no moves.</p>{/if}
					</div>
					<button class="back" onclick={() => menu = "main"}>◀ Back</button>
				{:else if menu === "bag"}
					{#if npcId}
						<div class="grid2">
							{#each npcMedicine as m (m.itemId)}
								<button class="btn ghost" disabled={!npcParty.length} onclick={() => dmItem = { itemId: m.itemId, target: acting?.id ?? npcParty[0].id, heal: null }}>{game.data?.items.get(m.itemId)?.name} ×{m.quantity}</button>
							{/each}
							{#if !npcMedicine.length}<p class="muted">{v.npcName}'s bag has nothing usable. (Give them items from the DM console.)</p>{/if}
						</div>
					{:else}
						<p class="muted">Wild Pokémon don't carry a bag.</p>
					{/if}
					<button class="back" onclick={() => menu = "main"}>◀ Back</button>
				{:else if menu === "pokemon"}
					{#if npcId}<p>{npcActiveIds.length < npcSendOut ? `Send out another (${npcActiveIds.length}/${npcSendOut} out):` : acting ? `Swap ${nameOf(acting)} for:` : "Send out:"}</p>{/if}
					<div class="grid2">
						{#if npcId}
							{#each npcParty as x (x.id)}
								<button class="btn choose" disabled={busy || !alive(x) || npcActiveIds.includes(x.id)} onclick={() => npcSwitch(x.id)}>
									<img class="sprite" src={spriteOf(game.species(x.speciesId), x.shiny)} alt="" width="40" height="40" />{nameOf(x)} {#if hasHp(x.hp)}<small>{x.hp.current}/{x.hp.max}</small>{/if}
								</button>
							{/each}
						{:else}
							{#each actors as x (x.id)}
								<button class="btn choose" class:on={acting?.id === x.id} onclick={() => { actingId = x.id; menu = "main" }}>
									<img class="sprite" src={spriteOf(game.species(x.speciesId), x.shiny)} alt="" width="40" height="40" />{nameOf(x)} {#if hasHp(x.hp)}<small>{x.hp.current}/{x.hp.max}</small>{/if}
								</button>
							{/each}
						{/if}
					</div>
					{#if !npcId}<p class="muted">Pick which wild Pokémon acts.</p>{/if}
					<button class="back" onclick={() => menu = "main"}>◀ Back</button>
				{:else if menu === "run"}
					{#if npcId}
						<p>Trainers don't run from battles. End the battle instead?</p>
						<div class="pair"><button class="btn ghost" onclick={() => menu = "main"}>Back</button><button class="btn mint" onclick={() => { menu = "main"; awardsOpen = true }}>End battle…</button></div>
					{:else if acting}
						<p>Have the wild <b>{nameOf(acting)}</b> flee? It leaves the battle (no XP, no capture).</p>
						<div class="pair"><button class="btn ghost" onclick={() => menu = "main"}>Back</button><button class="btn sky" disabled={busy} onclick={runAway}>Flee</button></div>
					{:else}
						<p class="muted">No wild Pokémon left to flee.</p><button class="back" onclick={() => menu = "main"}>◀ Back</button>
					{/if}
				{/if}
			{:else if !started}
				<p class="muted">Waiting for the DM to start the battle…</p>
			{:else if chooseLead || mustSwitch}
				<p><b>{chooseLead
					? (mySendOut > 1 ? `Which Pokémon will you throw out? (${myActiveIds.length + 1} of ${mySendOut})` : "Which Pokémon will you throw out?")
					: `${faintedOut ? game.pokemonName(faintedOut) : "Your Pokémon"} fainted! Who's next?`}</b></p>
				<div class="grid2">
					{#each game.party as p, i (p.id)}
						<button class="btn choose" disabled={busy || p.hp.current === 0 || myActiveIds.includes(p.id)} onclick={() => switchTo(p.id, chooseLead ? null : faintedOut?.id ?? null)}>
							<img class="sprite" src={spriteOf(game.species(p.speciesId), p.shiny)} alt="" width="40" height="40" />
							<span>{game.pokemonName(p)} <small>Lv{p.level} · {p.hp.current}/{p.hp.max}</small>{#if i === 0}<small class="px lead">Lead</small>{/if}</span>
						</button>
					{/each}
				</div>
			{:else if needInit.length}
				{@const en = needInit[0]}
				{@const p = myTrainer?.pokemon[en.pokemonId]}
				{#if p}
					<form class="prompt" onsubmit={(ev) => { ev.preventDefault(); submitInit(en.pokemonId) }}>
						<p><b>Roll initiative for {game.pokemonName(p)}!</b></p>
						<p class="mod">Initiative modifier: <b class="px">{initiativeMod(p.attributes) >= 0 ? "+" : ""}{initiativeMod(p.attributes)}</b> <small>(DEX {p.attributes.dex})</small></p>
						<label>What did you get at the table? (your d20 + the modifier)
							<!-- svelte-ignore a11y_autofocus -->
							<input type="number" inputmode="numeric" bind:value={initTotal} required autofocus />
						</label>
						<button class="btn red" disabled={busy || initTotal == null}>Lock in</button>
					</form>
				{/if}
			{:else if pendingMove && me}
				{@const mv = game.data?.moves.get(pendingMove)}
				{#if mv}
					{@const s = moveSummary(mv, me)}
					{@const eff = effectiveness(mv, target)}
					<form class="prompt" onsubmit={(ev) => { ev.preventDefault(); if (auto) autoMove(); else useMove() }}>
						<p><b>{mv.name}</b> → {target ? nameOf(target) : "?"}{#if target && acOf(target.speciesId)} <small>(AC {acOf(target.speciesId)})</small>{/if} <button type="button" class="linkish" onclick={() => popup.open({ kind: "move", id: mv.id })}>Details</button></p>
						<p class="mod">{#if s.toHit != null}To hit: <b>+{s.toHit}</b>{/if}{#if s.saveDc != null}Save: <b>DC {s.saveDc} {s.saveAttribute?.toUpperCase()}</b>{/if}{#if s.damage} · Damage: <b>{s.damage}</b>{/if}</p>
						{@render moveText(mv)}
						{#if eff}<p class="eff {eff.tone}">{eff.label}</p>{/if}
						{#if auto}
							<p class="mod">The dice are rolled for you.</p>
						{:else}
						<label>Damage rolled (0 for a miss; type effectiveness and recoil are worked out for you)
							<!-- svelte-ignore a11y_autofocus -->
							<input type="number" min="0" inputmode="numeric" bind:value={amount} required autofocus />
						</label>
						{/if}
						{#if !auto && amount != null && amount > 0 && target && (isDm || knowsType(target.speciesId))}
							{@const dealt = effectiveDamage(amount, multOf(mv, target.speciesId))}
							{@const rec = recoilDamage(dealt, recoilFraction(mv.description))}
							<p class="mod">{nameOf(target)} takes <b>{dealt}</b>{#if rec > 0 && me} · recoil: <b>{rec}</b> to {game.pokemonName(me)}{/if}</p>
						{:else if amount != null && amount > 0 && recoilFraction(mv.description) > 0}
							<p class="mod">Recoil is applied for you.</p>
						{/if}
						<div class="pair"><button type="button" class="btn ghost" onclick={() => { pendingMove = null; amount = null }}>Back</button><button class="btn mint" disabled={busy || (!auto && amount == null)}>{auto ? `Use ${mv.name}!` : "OK"}</button></div>
					</form>
				{/if}
			{:else if capture}
				<div class="prompt">
					{#if capture.stage === "throw"}<p><b>{game.data?.items.get(capture.ball)?.name}, go!</b></p>
					{:else if capture.stage === "roll" && auto}<p><b>Capture roll: {capture.roll}…</b></p>
					{:else if capture.stage === "roll"}
						<form onsubmit={(ev) => { ev.preventDefault(); submitCapture() }}>
							<p><b>Make your capture roll at the table!</b></p>
							{#if battle.dcs[capture.target]}<p class="mod">Needed: <b>DC {battle.dcs[capture.target].dc}</b></p>{/if}
							<label>Your capture roll total
								<!-- svelte-ignore a11y_autofocus -->
								<input type="number" inputmode="numeric" bind:value={capture.roll} required autofocus />
							</label>
							<button class="btn red" disabled={capture.roll == null}>Throw!</button>
						</form>
					{:else if capture.stage === "shake"}<p><b>…</b></p>
					{:else if capture.stage === "caught"}<p class="win"><b>Gotcha!</b> {capture.placed === "party" ? "It joined your party." : `It was sent to ${capture.placed}.`}</p><button class="btn sky" onclick={() => { capture = null; menu = "main" }}>Continue</button>
					{:else}<p><b>Oh no! It broke free!</b></p><button class="btn sky" onclick={() => { capture = null; menu = "main" }}>Continue</button>{/if}
				</div>
			{:else if menu === "main"}
				{#if currentEntry && currentEntry.trainerId === myTrainer?.id}<p class="yourturn px">Your turn!</p>{/if}
				{#if myOut.length > 1}
					<div class="chips" aria-label="Which Pokémon acts">
						{#each myOut as p (p.id)}<button class="chip-btn" class:on={p.id === myActiveId} onclick={() => myActingId = p.id}>{game.pokemonName(p)}</button>{/each}
					</div>
				{/if}
				{#if me && myOut.length > 1}<p class="acting">What will <b>{game.pokemonName(me)}</b> do?</p>{/if}
				{#if me}{@render pips(me.id)}{/if}
				<div class="grid2">
					<button class="btn red" disabled={!me || me.hp.current === 0} onclick={() => menu = "fight"}>Fight</button>
					<button class="btn gold" onclick={() => menu = "bag"}>Bag</button>
					<button class="btn mint" onclick={() => menu = "pokemon"}>Pokémon</button>
					<button class="btn sky" disabled={busy} onclick={runAway}>Run</button>
				</div>
				{#if currentEntry && currentEntry.trainerId === myTrainer?.id}
					<button class="btn ghost endturn" disabled={busy} onclick={() => run(battle.endMyTurn())}>End turn ▶</button>
				{/if}
			{:else if menu === "fight" && me}
				<div class="grid2">
					{#each me.moves as km (km.moveId)}
						{@const mv = game.data?.moves.get(km.moveId)}
						{#if mv}
							{@const s = moveSummary(mv, me)}
							{@const c = moveCost(mv.id)}
							<span class="mvwrap"><button class="btn move" style:--type={typeColor(mv.type)} disabled={s.ppLeft <= 0 || usedOf(me.id).includes(c)} onclick={() => pendingMove = mv.id}>
								<span class="mv">{mv.name}</span>
								<span class="meta">{#if s.toHit != null}+{s.toHit}{:else if s.saveDc != null}DC{s.saveDc}{/if}{#if s.damage} · {s.damage}{/if}</span>
								<span class="pp px">PP {s.ppLeft}/{mv.pp} · <span class="cost {c}">{COST_LABEL[c]}</span></span>
							</button><button class="mvinfo" onclick={() => popup.open({ kind: "move", id: mv.id })} aria-label="{mv.name} details" title="Move details">?</button></span>
						{/if}
					{/each}
				</div>
				<button class="back" onclick={() => menu = "main"}>◀ Back</button>
			{:else if menu === "bag"}
				<div class="grid2">
					{#if e.kind === "wild"}
						{#each balls as b (b.itemId)}
							<button class="btn" disabled={!target || !!target.trainerId} onclick={() => throwBall(b.itemId)}>{game.data?.items.get(b.itemId)?.name} ×{b.quantity}</button>
						{/each}
					{/if}
					{#each medicine as m (m.itemId)}
						{@const c = itemCostOf(game.data?.items.get(m.itemId)?.description)}
						<button class="btn ghost" disabled={!!me && usedOf(me.id).includes(c)} onclick={() => popup.open({ kind: "item", id: m.itemId, beforeUse: me ? async () => (await battle.act(me!.id, c, bonusLeftAfter(me!.id, me!.moves, c))).error ?? null : undefined })}>{game.data?.items.get(m.itemId)?.name} ×{m.quantity} <small class="cost {c}">{COST_LABEL[c]}</small></button>
					{/each}
					{#if !balls.length && !medicine.length}<p class="muted">Nothing usable in your bag.</p>{/if}
				</div>
				{#if e.kind === "trainer"}<p class="muted">You can't catch another trainer's Pokémon.</p>{/if}
				<button class="back" onclick={() => menu = "main"}>◀ Back</button>
			{:else if menu === "pokemon"}
				<p>{myActiveIds.length < mySendOut ? `Send out another (${myActiveIds.length}/${mySendOut} out):` : me ? `Swap ${game.pokemonName(me)} for:` : "Send out:"}</p>
				<div class="grid2">
					{#each game.party as p (p.id)}
						<button class="btn" disabled={busy || p.hp.current === 0 || myActiveIds.includes(p.id)} onclick={() => switchTo(p.id, myActiveIds.length < mySendOut ? null : myActiveId ?? null)}>{game.pokemonName(p)} <small>{p.hp.current}/{p.hp.max}</small></button>
					{/each}
				</div>
				<button class="back" onclick={() => menu = "main"}>◀ Back</button>
			{/if}
		</div>
	</div>
</section>

{#if awardsOpen}<BattleAwards onclose={() => awardsOpen = false} />{/if}
{/if}

<style>
	.battle { display: flex; flex-direction: column; min-height: 0; height: 100%; gap: 0; }
	.strip { background: var(--g-panel); border: 2px solid var(--g-edge); border-bottom: 0; border-radius: 6px 6px 0 0; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
	.title { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
	.round { font-size: 8px; color: var(--g-gold); }
	.autotag { font-size: 8px; color: var(--g-mint, #7fe0b0); }
	.over { font-size: 8px; color: var(--g-red); }
	.init { list-style: none; margin: 0; padding: 0; display: flex; gap: 4px; overflow-x: auto; }
	.init li { display: flex; align-items: center; gap: 4px; padding: 2px 8px 2px 2px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 999px; white-space: nowrap; font-size: 13px; }
	.init li.enemy { background: color-mix(in srgb, var(--g-red) 18%, var(--g-panel-2)); }
	.init li.now { box-shadow: 0 0 0 2px var(--g-gold); }
	.init img { width: 28px; height: 28px; }
	.tot { font-size: 9px; color: var(--g-gold); }
	input.tot { width: 52px; min-height: 26px; padding: 2px 4px; font-family: var(--g-ui); font-size: 13px; }
	.dmrow { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
	.reveal { font-size: 8px; color: var(--g-muted); display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
	.reveal label { display: flex; gap: 3px; align-items: center; font-family: var(--g-ui); font-size: 12px; color: var(--g-text); }
	.sm { min-height: 34px; padding: 6px 10px; font-size: 8px; }
	.xs { min-height: 28px; padding: 2px 6px; font-size: 7px; }

	.field { position: relative; flex: 1; min-height: 300px; display: flex; flex-direction: column; justify-content: space-between; padding: 10px; border: 2px solid var(--g-edge);
		background: linear-gradient(180deg, #7fc6ff 0%, #bfe6ff 42%, #9ed67a 42%, #6fb552 100%); overflow: auto; }
	.field[data-biome="cave"], .field[data-biome="ruin"] { background: linear-gradient(180deg, #2c2a3a 0%, #45405a 42%, #5a5168 42%, #3a3446 100%); }
	.field[data-biome="ocean"], .field[data-biome="beach"], .field[data-biome="lake"], .field[data-biome="pond"], .field[data-biome="river"], .field[data-biome="riverside"], .field[data-biome="reef"] { background: linear-gradient(180deg, #8fd3ff 0%, #c9ecff 40%, #3c8fd6 40%, #2a6fb0 100%); }
	.field[data-biome="desert"], .field[data-biome="badland"] { background: linear-gradient(180deg, #ffd38a 0%, #ffe9bf 42%, #e2b56a 42%, #c99349 100%); }
	.field[data-biome="volcano"] { background: linear-gradient(180deg, #4a1f1f 0%, #8a3a2a 42%, #5a2d24 42%, #3a1c18 100%); }
	.field[data-biome="glacier"], .field[data-biome="tundra"], .field[data-biome="polar-sea"] { background: linear-gradient(180deg, #cfe9ff 0%, #f2fbff 42%, #dfeef8 42%, #b9d6ea 100%); }
	.field[data-biome="city"], .field[data-biome="industrial"] { background: linear-gradient(180deg, #9fb0c8 0%, #d3dbe6 42%, #8a929e 42%, #6c737e 100%); }

	.enemies { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; align-items: flex-start; }
	.npcimg { width: 96px; height: 96px; image-rendering: pixelated; vertical-align: bottom; filter: drop-shadow(0 3px 0 rgb(0 0 0 / 0.3)); }
	.npc { width: 100%; text-align: right; font-size: 9px; color: #fff; text-shadow: 0 2px 0 #000; margin: 0; }
	.foe { all: unset; cursor: pointer; position: relative; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 4px; border-radius: 8px; }
	.foe.acting .hud { box-shadow: 0 0 0 2px var(--g-red); }
	.foe.selected { background: rgb(255 255 255 / 0.18); box-shadow: 0 0 0 2px var(--g-gold); }
	.foe:focus-visible { outline: 2px solid var(--g-gold); }
	.foe.gone .mon img { filter: grayscale(1) opacity(0.4); }
	.foe.reserve { opacity: 0.55; }
	.foe.reserve .mon { width: 70px; height: 70px; }
	@media (max-width: 700px) {
		.mon, .ally.mine .mon, .ally.mine.multi .mon { width: 80px; height: 80px; }
		.ally:not(.mine) .mon { width: 60px; height: 60px; }
		.hud { min-width: 120px; }
	}
	.hud { display: flex; flex-direction: column; gap: 4px; min-width: 150px; padding: 6px 8px; background: rgb(20 24 38 / 0.92); border: 2px solid var(--g-edge); box-shadow: 0 0 0 2px var(--g-line); border-radius: 6px; color: var(--g-text); }
	.hud .row { display: flex; justify-content: space-between; gap: 6px; }
	.lv { font-size: 8px; color: var(--g-gold); }
	.status, .who, .dc, .caught { font-size: 7px; }
	.status { color: var(--g-violet); text-transform: uppercase; }
	.who { color: var(--g-muted); }
	.dc { color: var(--g-sky); }
	.caught { color: var(--g-mint); }
	.mon { position: relative; width: 110px; height: 110px; display: grid; place-items: end center; transition: transform 300ms steps(6), opacity 300ms; }
	.mon img { width: 100%; height: auto; position: relative; z-index: 1; }
	.mon.back img { transform: scaleX(-1); }
	.mon.absorbed { transform: scale(0.05); opacity: 0; }
	.platform { position: absolute; bottom: 4%; left: 6%; right: 6%; height: 18%; border-radius: 50%; background: rgb(0 0 0 / 0.18); }
	.dmfoe { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; background: rgb(20 24 38 / 0.85); padding: 4px; border-radius: 6px; align-self: flex-end; }
	.dmfoe input { width: 64px; min-height: 28px; padding: 2px 6px; }
	.dmfoe label { display: flex; align-items: center; gap: 4px; font-size: 7px; color: var(--g-muted); }
	.allies { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
	.ally { display: flex; align-items: flex-end; gap: 6px; flex-wrap: wrap; }
	.ally:not(.mine) .mon { width: 80px; height: 80px; }
	.ally.mine .mon { width: 140px; height: 140px; }
	.ally.mine.multi .mon { width: 100px; height: 100px; }
	button.mon { all: unset; position: relative; display: grid; place-items: end center; cursor: pointer; }
	button.mon:disabled { cursor: default; }
	.ally.actingme .hud { box-shadow: 0 0 0 2px var(--g-gold); }

	/* Poké Ball: arcs to the target, swallows it, shakes three times, then clicks shut or bursts open */
	.ball { position: absolute; left: 50%; bottom: 30px; width: 26px; height: 26px; margin-left: -13px; border-radius: 50%; z-index: 5;
		background: linear-gradient(var(--g-red) 0 44%, #111 44% 56%, #f2f2f2 56%); border: 2px solid #111; }
	.ball::after { content: ""; position: absolute; inset: 8px; border-radius: 50%; background: #f2f2f2; border: 2px solid #111; }
	.ball.throw { animation: throw 1s steps(14) both; }
	.ball.shake { animation: shake 0.8s steps(8) 3; }
	.ball.caught { animation: click 0.6s steps(4) both; }
	.ball.broke { animation: burst 0.5s steps(5) forwards; }
	@keyframes throw { 0% { transform: translate(-260px, 260px) rotate(-540deg) scale(0.6); } 60% { transform: translate(-60px, -60px) rotate(-120deg) scale(1); } 100% { transform: translate(0, 0) rotate(0) scale(1); } }
	@keyframes shake { 0%, 100% { transform: rotate(0); } 25% { transform: rotate(-25deg); } 75% { transform: rotate(25deg); } }
	@keyframes click { 0% { filter: brightness(1); } 50% { filter: brightness(2) drop-shadow(0 0 10px var(--g-gold)); } 100% { filter: brightness(1) drop-shadow(0 0 6px var(--g-gold)); } }
	@keyframes burst { to { transform: scale(1.8); opacity: 0; } }
	@media (prefers-reduced-motion: reduce) { .ball, .mon { animation: none !important; transition: none; } }

	.console { display: grid; grid-template-columns: 1fr minmax(260px, 48%); gap: 10px; padding: 10px; background: var(--g-panel); border: 2px solid var(--g-edge); border-top: 0; border-radius: 0 0 6px 6px; }
	@media (max-width: 700px) { .console { grid-template-columns: 1fr; } }
	.log { background: #f4f1e8; color: #22222a; border: 3px solid #3a3f55; border-radius: 6px; padding: 8px 12px; min-height: 96px; font-size: 15px; box-shadow: inset 0 0 0 2px #c9c3b0; }
	.log p { margin: 0 0 2px; }
	.commands { display: flex; flex-direction: column; gap: 6px; }
	.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
	.move { background: color-mix(in srgb, var(--type) 70%, #111); display: flex; flex-direction: column; align-items: flex-start; gap: 3px; text-align: left; text-transform: none; }
	.mv { font-size: 9px; }
	.meta { font-family: var(--g-ui); font-size: 12px; }
	.pp { font-size: 7px; color: var(--g-gold); }
	.mvwrap { position: relative; display: flex; }
	.cost { color: #fff; }
	.cost.bonus { color: var(--g-sky, #7cc4ff); }
	.cost.reaction { color: var(--g-mint, #7fe0b0); }
	.pips { display: flex; gap: 6px; flex-wrap: wrap; margin: 0; }
	.pip { font-size: 11px; padding: 3px 8px; border-radius: 999px; border: 2px solid var(--g-edge); background: var(--g-panel-2); color: var(--g-text); }
	.pip::before { content: "● "; color: var(--g-gold); }
	.pip.spent { opacity: 0.45; text-decoration: line-through; }
	.pip.spent::before { content: "○ "; color: var(--g-muted); }
	.endturn { width: 100%; margin-top: 6px; }
	.mvtext { max-height: 160px; overflow-y: auto; padding: 6px 8px; background: rgb(0 0 0 / 0.25); border-radius: 4px; font-size: 13px; line-height: 1.4; }
	.mvtext p { margin: 0 0 6px; }
	.mvfacts { font-size: 8px; color: var(--g-gold); }
	.eff.unknown { color: var(--g-muted); }
	.mvwrap .move { flex: 1; padding-right: 30px; }
	.mvwrap .mvinfo { position: absolute; top: 4px; right: 4px; width: 24px; height: 24px; border-radius: 50%; border: 2px solid var(--g-line); background: rgb(0 0 0 / 0.45); color: #fff; font: inherit; font-size: 12px; cursor: pointer; padding: 0; }
	.linkish { background: none; border: 0; padding: 0; color: var(--g-sky, #7cc4ff); text-decoration: underline; cursor: pointer; font: inherit; font-size: 0.85em; }
	.back { all: unset; cursor: pointer; font-family: var(--g-pixel); font-size: 8px; color: var(--g-muted); padding: 6px 2px; }
	.prompt { display: flex; flex-direction: column; gap: 8px; }
	.prompt form { display: flex; flex-direction: column; gap: 8px; }
	.prompt p { margin: 0; }
	.prompt label { display: flex; flex-direction: column; gap: 4px; color: var(--g-muted); font-size: 13px; }
	.mod b { color: var(--g-gold); }
	.eff { padding: 4px 8px; border-radius: 4px; font-weight: 700; }
	.eff.super { background: #7a2a14; color: #ffd7c9; }
	.eff.weak { background: #2d3a55; color: #cfe0ff; }
	.eff.immune { background: #333; color: #ddd; }
	.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
	.err { margin: 0; padding: 6px 10px; background: var(--g-red-dark); border-radius: 4px; }
	.muted { color: var(--g-muted); margin: 0; }
	.win { color: var(--g-mint); }
	.choose { display: flex; align-items: center; gap: 6px; text-align: left; text-transform: none; font-family: var(--g-ui); font-size: 14px; }
	.choose.on { box-shadow: 0 0 0 2px var(--g-gold); }
	.choose .pick { margin-left: auto; color: var(--g-gold); font-size: 9px; }
	.howmany { display: flex; gap: 8px; align-items: center; color: var(--g-muted); font-size: 13px; }
	.reveal select { min-height: 26px; padding: 0 4px; font-family: var(--g-ui); font-size: 12px; }
	.choose img { width: 40px; height: 40px; flex: none; }
	.choose small { color: var(--g-muted); }
	.choose .lead { color: var(--g-gold); font-size: 7px; margin-left: 6px; }
	.acting { margin: 0; }
	.chips { display: flex; flex-wrap: wrap; gap: 6px; }
	.chip-btn { all: unset; cursor: pointer; padding: 4px 10px; border-radius: 999px; border: 2px solid var(--g-edge); background: var(--g-panel-2); font-size: 13px; }
	.chip-btn.on { background: var(--g-red); color: #fff; }
	.prompt select { min-height: 36px; }
	.yourturn { margin: 0; color: var(--g-gold); font-size: 9px; animation: blink 0.8s steps(2) infinite; }
	@keyframes blink { 50% { opacity: 0.3; } }
</style>
