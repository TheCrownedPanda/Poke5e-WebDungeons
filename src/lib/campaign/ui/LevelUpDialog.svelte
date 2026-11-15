<script lang="ts">
	// Guided Pokémon level-up (Poke5e 2024): evolution, HP (real roll or average), ability points, one move swap, ability.
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import {
		applyLevelUp, defaultChoices, evolutionAsi, evolutionOptions, hpGain, levelFeatures, scoreCap, type LevelUpChoices,
	} from "../levelup"
	import { ATTRIBUTES, modifier, movesAvailableAtLevel } from "../rules"
	import type { Attribute, OwnedPokemon } from "../types"
	import { typeColor } from "./types"

	let { pokemon, onclose }: { pokemon: OwnedPokemon, onclose: () => void } = $props()

	let dialog: HTMLDialogElement
	// svelte-ignore state_referenced_locally
	const start = $state.snapshot(pokemon) as OwnedPokemon
	const newLevel = start.level + 1
	const features = levelFeatures(newLevel)
	const evolutions = evolutionOptions(start.speciesId, newLevel, game.data?.evolutions ?? [])
	const fromSpecies = game.species(start.speciesId)!

	let speciesId = $state(start.speciesId)
	let rollMode = $state<"average" | "roll">("average")
	let roll = $state<number | null>(null)
	let choices = $state<LevelUpChoices>(defaultChoices(start, fromSpecies))
	let replaceMove = $state<string>("")
	let learnMove = $state<string>("")
	let error = $state<string | null>(null)
	let busy = $state(false)

	let target = $derived(game.species(speciesId)!)
	let evolving = $derived(speciesId !== start.speciesId)

	const pickSpecies = (id: string) => {
		speciesId = id
		const d = defaultChoices(start, game.species(id)!)
		choices = { ...d, attributes: { ...start.attributes }, moves: choices.moves }
	}

	let learnable = $derived(movesAvailableAtLevel(target, newLevel).filter((id) => !start.moves.some((m) => m.moveId === id)))
	let movesNow = $derived.by(() => {
		let list = start.moves.map((m) => ({ ...m }))
		if (learnMove) {
			if (replaceMove) list = list.map((m) => m.moveId === replaceMove ? { moveId: learnMove, ppUsed: 0 } : m)
			else if (list.length < 4) list = [...list, { moveId: learnMove, ppUsed: 0 }]
		}
		return list
	})

	let result = $derived(applyLevelUp(start, { ...choices, speciesId, moves: movesNow, hpRoll: rollMode === "roll" ? roll : null }, {
		species: game.species, evolutions: game.data?.evolutions ?? [],
	}))
	let hp = $derived(hpGain(start, target, choices.attributes, evolving))
	let cap = $derived(scoreCap(newLevel, target.sr))
	let pointsLeft = $derived(result.asiAvailable - result.asiSpent)
	let abilityOptions = $derived(target.abilities.filter((a) => !a.hidden))
	let keepsAbility = $derived(target.abilities.some((a) => a.id === start.abilityId))

	const bump = (a: Attribute, d: 1 | -1) => {
		const v = choices.attributes[a] + d
		if (v < start.attributes[a] || v > Math.max(cap, start.attributes[a])) return
		if (d > 0 && pointsLeft <= 0) return
		choices = { ...choices, attributes: { ...choices.attributes, [a]: v } }
	}
	const moveName = (id: string) => game.data?.moves.get(id)?.name ?? id
	const abilityName = (id: string) => game.data?.abilities.get(id)?.name ?? id

	const confirm = async () => {
		busy = true
		error = await game.levelUpPokemon(start, { ...choices, speciesId, moves: movesNow, hpRoll: rollMode === "roll" ? roll : null })
		busy = false
		if (!error) dialog.close()
	}

	$effect(() => { dialog?.showModal() })
</script>

<dialog bind:this={dialog} class="lvl" onclose={onclose} aria-label="Level up">
	<header>
		<div class="sprites">
			<img class="sprite" src={spriteOf(fromSpecies, start.shiny)} alt="" width="96" height="96" />
			{#if evolving}<span class="arrow px">▶</span><img class="sprite evo" src={spriteOf(target, start.shiny)} alt="" width="96" height="96" />{/if}
		</div>
		<div>
			<h2 class="px">{game.pokemonName(start)}</h2>
			<p class="px lv">Lv {start.level} ▶ <b>Lv {newLevel}</b></p>
			<p class="feat">
				{#if features.newMoves}<span class="chip" style:background="#2f7fd0">New moves</span>{/if}
				{#if features.asi}<span class="chip" style:background="#c99419">{features.peakPower ? "Peak power" : "Ability scores"}</span>{/if}
				{#if features.damageIncrease}<span class="chip" style:background="var(--g-red-dark)">Damage increase</span>{/if}
			</p>
		</div>
		<button class="btn ghost close" onclick={() => dialog.close()} aria-label="Close">✕</button>
	</header>

	<div class="body scroll">
		{#if evolutions.length}
			<section>
				<h3 class="px">Evolution</h3>
				<div class="opts">
					<label class="opt" class:on={!evolving}><input type="radio" checked={!evolving} onchange={() => pickSpecies(start.speciesId)} /> Stay as {fromSpecies.name}</label>
					{#each evolutions as o (o.evolution.id)}
						{@const sp = game.species(o.evolution.to)}
						{#if sp}
							<label class="opt" class:on={speciesId === sp.id}>
								<input type="radio" checked={speciesId === sp.id} onchange={() => pickSpecies(sp.id)} />
								<img class="sprite" src={spriteOf(sp, start.shiny)} alt="" width="40" height="40" />
								<span>
									Evolve into <b>{sp.name}</b> <small>(+{evolutionAsi(o.evolution)} pts)</small>
									{#each o.otherConditions as c, i (i)}<span class="cond">needs {c.type === "item" ? c.value : `${c.type}: ${c.value}`}</span>{/each}
								</span>
							</label>
						{/if}
					{/each}
				</div>
				{#if evolving}<p class="hint">Evolving: +{2 * newLevel} HP, {target.hitDice} hit die, AC {target.ac}, {target.type.join("/")} type. Any extra conditions above are up to your table.</p>{/if}
			</section>
		{/if}

		<section>
			<h3 class="px">Hit points</h3>
			<div class="opts row">
				<label class="opt" class:on={rollMode === "average"}><input type="radio" bind:group={rollMode} value="average" /> Take average (+{hp.average})</label>
				<label class="opt" class:on={rollMode === "roll"}><input type="radio" bind:group={rollMode} value="roll" /> I rolled my {target.hitDice}:
					<input type="number" min="1" max={hp.die} bind:value={roll} class="roll" disabled={rollMode !== "roll"} aria-label="Hit die roll" />
				</label>
			</div>
			<p class="hint">Gain {result.hpGain} = {rollMode === "roll" ? (roll ?? "?") : `avg ${hp.average - hp.fixed}`} + CON {modifier(choices.attributes.con)}{hp.fixed - modifier(choices.attributes.con) - (evolving ? 2 * newLevel : 0) > 0 ? ` + ${hp.fixed - modifier(choices.attributes.con) - (evolving ? 2 * newLevel : 0)} (CON, retroactive)` : ""}{evolving ? ` + ${2 * newLevel} (evolution)` : ""} → <b>{result.pokemon.hp.max} max HP</b></p>
		</section>

		{#if result.asiAvailable > 0}
			<section>
				<h3 class="px">Ability scores <span class="left" class:zero={pointsLeft === 0}>{pointsLeft} left</span></h3>
				<div class="attrs">
					{#each ATTRIBUTES as a (a)}
						<div class="attr" class:up={choices.attributes[a] > start.attributes[a]}>
							<span class="px">{a}</span>
							<b>{choices.attributes[a]}</b>
							<div class="pm">
								<button class="btn ghost tiny" onclick={() => bump(a, -1)} disabled={choices.attributes[a] <= start.attributes[a]} aria-label="Lower {a}">−</button>
								<button class="btn ghost tiny" onclick={() => bump(a, 1)} disabled={pointsLeft <= 0 || choices.attributes[a] >= cap} aria-label="Raise {a}">+</button>
							</div>
						</div>
					{/each}
				</div>
				<p class="hint">Max {cap}{evolving ? "; evolution points: no more than 4 into one score" : ""}. Feats instead of points: record them with your DM for now.</p>
			</section>
		{/if}

		<section>
			<h3 class="px">Moves</h3>
			<p class="hint">You may replace one move with any move {target.name} learns at level {newLevel} or lower.</p>
			<div class="moves-pick">
				<select bind:value={learnMove} aria-label="Learn move">
					<option value="">Keep current moves</option>
					{#each learnable as id (id)}<option value={id}>Learn {moveName(id)}</option>{/each}
				</select>
				{#if learnMove && start.moves.length >= 4}
					<select bind:value={replaceMove} aria-label="Forget move">
						<option value="">…forgetting which?</option>
						{#each start.moves as m (m.moveId)}<option value={m.moveId}>Forget {moveName(m.moveId)}</option>{/each}
					</select>
				{/if}
			</div>
			<ul class="movelist">
				{#each movesNow as m (m.moveId)}
					{@const mv = game.data?.moves.get(m.moveId)}
					<li style:--type={typeColor(mv?.type ?? "normal")} class:new={!start.moves.some((x) => x.moveId === m.moveId)}>{moveName(m.moveId)}</li>
				{/each}
			</ul>
		</section>

		{#if evolving && !keepsAbility}
			<section>
				<h3 class="px">Ability</h3>
				<p class="hint">{target.name} can't have {abilityName(start.abilityId)}. Pick one of its abilities:</p>
				<select bind:value={choices.abilityId}>
					{#each abilityOptions as a (a.id)}<option value={a.id}>{abilityName(a.id)}</option>{/each}
				</select>
			</section>
		{/if}

		{#if result.errors.length}
			<ul class="errors">{#each result.errors as e, i (i)}<li>{e}</li>{/each}</ul>
		{/if}
		{#if error}<p class="errors">{error}</p>{/if}
	</div>

	<footer>
		{#if game.isDm && result.errors.length}<span class="px dm">DM override</span>{/if}
		<button class="btn ghost" onclick={() => dialog.close()}>Not now</button>
		<button class="btn red" disabled={busy || (result.errors.length > 0 && !game.isDm) || (learnMove !== "" && start.moves.length >= 4 && !replaceMove)} onclick={confirm}>
			{evolving ? "Evolve & level up" : "Level up!"}
		</button>
	</footer>
</dialog>

<style>
	.lvl {
		width: min(560px, calc(100vw - 24px));
		max-height: calc(100dvh - 24px);
		padding: 0;
		color: var(--g-text);
		background: var(--g-panel);
		border: 2px solid var(--g-edge);
		box-shadow: 0 0 0 2px var(--g-gold), 0 12px 40px rgb(0 0 0 / 0.6);
		border-radius: 8px;
		flex-direction: column;
	}
	.lvl[open] { display: flex; }
	.lvl::backdrop { background: rgb(5 6 12 / 0.75); }
	header { display: flex; gap: 12px; align-items: center; padding: 12px; background: linear-gradient(135deg, #3b2f12, var(--g-panel-2)); border-bottom: 2px solid var(--g-edge); }
	.sprites { display: flex; align-items: center; gap: 4px; }
	.sprites img { width: 80px; height: 80px; }
	.evo { animation: glow 1.2s steps(6) infinite alternate; }
	.arrow { font-size: 12px; color: var(--g-gold); }
	h2 { font-size: 12px; margin: 0; }
	.lv { font-size: 9px; color: var(--g-muted); margin: 6px 0; }
	.lv b { color: var(--g-gold); }
	.feat { margin: 0; display: flex; gap: 4px; flex-wrap: wrap; }
	.close { margin-left: auto; align-self: flex-start; min-width: 40px; }
	.body { padding: 12px; display: flex; flex-direction: column; gap: 16px; overflow-y: auto; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 0 0 8px; display: flex; justify-content: space-between; }
	.left { color: var(--g-gold); }
	.left.zero { color: var(--g-mint); }
	.hint { margin: 6px 0 0; color: var(--g-muted); font-size: 13px; }
	.opts { display: flex; flex-direction: column; gap: 6px; }
	.opts.row { flex-direction: row; flex-wrap: wrap; }
	.opt { display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; cursor: pointer; }
	.opt.on { box-shadow: 0 0 0 2px var(--g-gold); }
	.opt img { width: 40px; height: 40px; }
	.cond { display: inline-block; margin-left: 6px; font-size: 12px; color: var(--g-gold); }
	.roll { width: 64px; min-height: 32px; padding: 4px 6px; }
	.attrs { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }
	@media (max-width: 460px) { .attrs { grid-template-columns: repeat(3, 1fr); } }
	.attr { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 6px 2px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.attr.up { box-shadow: 0 0 0 2px var(--g-mint); }
	.attr span { font-size: 7px; color: var(--g-muted); text-transform: uppercase; }
	.attr b { font-size: 18px; }
	.pm { display: flex; gap: 4px; }
	.tiny { min-height: 28px; min-width: 28px; padding: 2px; font-size: 12px; }
	.moves-pick { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
	.moves-pick select { flex: 1; min-width: 160px; }
	.movelist { list-style: none; margin: 8px 0 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
	.movelist li { padding: 6px 10px; border-left: 6px solid var(--type); background: color-mix(in srgb, var(--type) 18%, var(--g-panel-2)); border-radius: 4px; }
	.movelist li.new { box-shadow: 0 0 0 2px var(--g-gold); }
	.errors { margin: 0; padding: 8px 12px 8px 26px; background: var(--g-red-dark); border-radius: 4px; color: #fff; font-size: 14px; }
	p.errors { padding-left: 12px; }
	footer { display: flex; gap: 8px; padding: 12px; border-top: 2px solid var(--g-edge); align-items: center; }
	footer .btn:last-child { flex: 1; }
	.dm { font-size: 8px; color: var(--g-red); margin-right: auto; }
	@keyframes glow { to { filter: drop-shadow(0 0 8px var(--g-gold)) brightness(1.3); } }
	@media (prefers-reduced-motion: reduce) { .evo { animation: none; } }
</style>
