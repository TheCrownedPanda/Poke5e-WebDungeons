<script lang="ts">
	// Port of TheCrownedPanda/Pokemon5e-Tools-Module "Pokémon Encounter Generator" (templates/encounter.hbs + scripts/encounter-app.js).
	// Same sections, options and defaults; "Place on Scene" becomes "Save for later" / "Send to players now".
	import { game } from "../store.svelte"
	import { dmConsole } from "../console.svelte"
	import { encounterState as es, DEFAULT_GENERATOR, type GeneratorConfig } from "../encounters.svelte"
	import { spriteOf } from "../gameData"
	import {
		encounterDifficulty, ENCOUNTER_SIZE_LIMIT, experienceBudget, filterPool, generateEncounter, makeOneShiny, REGIONS,
		rollShinies, sortEncounter, SR_VALUES, srLabel, toEncounterSpecies, totalCount, totalExperience, totalShinies, TYPES,
		type EncounterGroup,
	} from "../tools/generator"
	import { buildEncounterPokemon } from "../tools/encounterBuild"
	import { battle } from "../battle.svelte"

	let { initial = null }: { initial?: GeneratorConfig | null } = $props()

	// svelte-ignore state_referenced_locally
	let s = $state<GeneratorConfig>(structuredClone(initial ?? DEFAULT_GENERATOR))
	let encounter = $state<EncounterGroup[]>([])
	let noMatches = $state(false)
	let pinText = $state("")
	let title = $state("")
	let tableName = $state("")
	let participants = $state<string[]>([])
	let busy = $state(false)
	let message = $state<string | null>(null)

	const includeFakemon = $derived(!!game.settings.includeFakemon)
	const allSpecies = $derived([...(game.data?.species.values() ?? [])].map(toEncounterSpecies).filter((sp) => includeFakemon || !sp.fk))
	const speciesNames = $derived(allSpecies.map((sp) => sp.name).sort())
	const playerTrainers = $derived(dmConsole.trainers.filter((t) => t.owner_id))

	/** With an empty party the site assumes four level-1 players. */
	const effectivePlayers = () => s.players.length ? s.players : Array.from({ length: 4 }, () => ({ level: 1, numberOfPokemon: 1 }))
	let budget = $derived(experienceBudget(effectivePlayers(), s.difficulty))
	let exp = $derived(totalExperience(encounter))
	let count = $derived(totalCount(encounter))
	let difficulty = $derived(encounterDifficulty(exp, budget, s.difficulty))

	const addPlayer = () => s.players.push({ level: 1, numberOfPokemon: 1 })
	const removePlayer = (i: number) => {
		s.players.splice(i, 1)
		if (!s.players.length) s.players.push({ level: 1, numberOfPokemon: 1 })
	}
	/** "Load Player Characters": every player's trainer in the campaign, with their party size. */
	const loadParty = () => {
		if (!playerTrainers.length) return message = "No player trainers in this campaign yet."
		s.players = playerTrainers.map((t) => ({
			level: Math.min(20, Math.max(1, t.level)),
			numberOfPokemon: Math.max(1, dmConsole.pokemonOf(t.id).filter((p) => p.location === "party").length),
		}))
		participants = playerTrainers.map((t) => t.id)
	}
	const addPin = () => {
		const wanted = pinText.trim().toLowerCase()
		if (!wanted) return
		const sp = allSpecies.find((x) => x.name.toLowerCase() === wanted)
		if (!sp) return message = `No Pokémon named "${pinText.trim()}" was found. Pick one from the suggestions.`
		s.pins.push({ speciesId: sp.id, level: "", count: 1, shiny: false })
		pinText = ""
	}

	const generate = () => {
		message = null
		const players = effectivePlayers()
		const pool = filterPool(allSpecies, {
			biome: s.biome, type: s.type, regionType: s.regionType, regionName: s.regionName,
			minSr: s.minSr === "" ? null : Number(s.minSr), maxSr: s.maxSr === "" ? null : Number(s.maxSr),
		})
		if (!pool.length && !s.pins.length) { encounter = []; noMatches = true; return }
		const pinned = s.pins.map((pin) => ({
			species: allSpecies.find((sp) => sp.id === pin.speciesId)!,
			level: pin.level === "" ? null : Number(pin.level),
			count: pin.count,
			shiny: pin.shiny,
		})).filter((pin) => pin.species)
		const next = generateEncounter({
			pool, targetExp: experienceBudget(players, s.difficulty),
			pokemonLimit: s.limited === "yes" ? s.limit : Infinity,
			maxLevel: Math.max(...players.map((p) => p.level)),
			pinned,
		})
		rollShinies(next, game.settings.shinyOdds)
		if (s.forceShiny && next.length && !totalShinies(next)) makeOneShiny(next)
		encounter = sortEncounter(next)
		noMatches = encounter.length === 0
	}
	const makeShiny = () => {
		const copy = $state.snapshot(encounter) as EncounterGroup[]
		if (!makeOneShiny(copy)) message = "Every Pokémon in this encounter is already shiny."
		encounter = copy
	}
	$effect(() => {
		// Ticking "guarantee a shiny" on an encounter already on screen makes one shiny right away (as in the module).
		if (s.forceShiny && encounter.length && !totalShinies(encounter)) makeShiny()
	})

	const save = async (launch: boolean) => {
		if (!encounter.length) return
		busy = true
		const pokemon = buildEncounterPokemon($state.snapshot(encounter) as EncounterGroup[], game.species)
		const biomeName = game.data?.biomes.find((b) => b.id === s.biome)?.name
		const r = await es.create({
			kind: "wild",
			title: title.trim() || `Wild encounter${biomeName ? ` · ${biomeName}` : ""}`,
			status: launch ? "active" : "draft",
			biome: s.biome || null,
			participants: launch ? participants : [],
			config: $state.snapshot(s) as unknown as Record<string, unknown>,
		}, pokemon)
		busy = false
		message = r.error ?? (launch ? `Sent to ${participants.length} player${participants.length === 1 ? "" : "s"}.` : "Saved. Launch it from Saved encounters.")
		if (!r.error) { encounter = []; title = "" }
		if (!r.error && launch && r.id) await battle.open(r.id)
	}
	const saveTable = async () => {
		if (!tableName.trim()) return message = "Name the table, e.g. Route 1."
		message = (await es.saveTable(tableName, $state.snapshot(s) as GeneratorConfig)) ?? `Saved encounter table “${tableName.trim()}”.`
	}
	const cleanup = async () => {
		const r = await es.cleanup()
		message = r.error ?? `Deleted ${r.count} generated Pokémon that nobody owns.`
	}
	const img = (g: EncounterGroup) => spriteOf(game.species(g.species.id), (g.shiny ?? 0) > 0)
</script>

<div class="gen">
	<section class="sec">
		<h3 class="px">Party</h3>
		{#each s.players as p, i (i)}
			<div class="player">
				<span class="lbl">Player {i + 1}</span>
				<label>Level <input type="number" min="1" max="20" bind:value={p.level} /></label>
				<label>Pokémon <input type="number" min="1" bind:value={p.numberOfPokemon} /></label>
				{#if s.players.length > 1}<button class="btn ghost small" onclick={() => removePlayer(i)} aria-label="Remove player">✕</button>{/if}
			</div>
		{/each}
		<div class="row">
			<button class="btn small" onclick={addPlayer}>+ Add Player</button>
			<button class="btn small" onclick={loadParty}>Load Player Characters</button>
		</div>
	</section>

	<section class="sec">
		<h3 class="px">Configuration</h3>
		<div class="grid">
			<label>Biome <select bind:value={s.biome}><option value="">- None -</option>{#each game.data?.biomes ?? [] as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</select></label>
			<label>Type in common <select bind:value={s.type}><option value="">- None -</option>{#each TYPES as t (t)}<option value={t}>{t[0].toUpperCase() + t.slice(1)}</option>{/each}</select></label>
			<label>Region filter <select bind:value={s.regionType}><option value="native">Native to</option><option value="found in">Found in</option></select></label>
			<label>Region <select bind:value={s.regionName}><option value="">Any</option>{#each REGIONS as r (r)}<option value={r}>{r}</option>{/each}</select></label>
			<label>Difficulty <select bind:value={s.difficulty}><option value="low">Low</option><option value="moderate">Moderate</option><option value="high">High</option></select></label>
			<label>Pokémon limit
				<span class="inline">
					<select bind:value={s.limited}><option value="no">No</option><option value="yes">Yes</option></select>
					{#if s.limited === "yes"}<input type="number" min="1" bind:value={s.limit} />{/if}
				</span>
			</label>
			<label>Rarity (SR) from <select bind:value={s.minSr}><option value="">Any</option>{#each SR_VALUES as v (v)}<option value={String(v)}>{srLabel(v)}</option>{/each}</select></label>
			<label>Rarity (SR) up to <select bind:value={s.maxSr}><option value="">Any</option>{#each SR_VALUES as v (v)}<option value={String(v)}>{srLabel(v)}</option>{/each}</select></label>
		</div>
		<label class="check"><input type="checkbox" bind:checked={s.forceShiny} /> Guarantee at least one shiny <span class="hint">(every encounter will include one)</span></label>
		<p class="budget"><strong>{budget} XP</strong> budget · shiny odds 1 in {game.settings.shinyOdds}{includeFakemon ? " · Fakémon on" : ""}</p>
	</section>

	<section class="sec">
		<h3 class="px">Guaranteed Pokémon</h3>
		{#each s.pins as pin, i (i)}
			<div class="pin">
				<span class="name">{allSpecies.find((sp) => sp.id === pin.speciesId)?.name ?? pin.speciesId}</span>
				<label>Lv <select bind:value={pin.level}><option value="">Auto</option>{#each Array.from({ length: 20 }, (_v, n) => n + 1) as n (n)}<option value={String(n)}>{n}</option>{/each}</select></label>
				<label>× <input type="number" min="1" bind:value={pin.count} /></label>
				<label class="check"><input type="checkbox" bind:checked={pin.shiny} /> ✨</label>
				<button class="btn ghost small" onclick={() => s.pins.splice(i, 1)} aria-label="Remove">✕</button>
			</div>
		{/each}
		<div class="row">
			<input list="gen-species" bind:value={pinText} placeholder="Type a Pokémon name, e.g. Sprigatito" autocomplete="off" class="grow"
				onkeydown={(e) => { if (e.key === "Enter") { e.preventDefault(); addPin() } }} />
			<datalist id="gen-species">{#each speciesNames as n (n)}<option value={n}></option>{/each}</datalist>
			<button class="btn small" onclick={addPin}>+ Add</button>
		</div>
		<p class="hint">Always included in the encounter. Level "Auto" rolls one like the others. They count toward the XP budget, and the rest of the encounter is rolled to fill what is left.</p>
	</section>

	<div class="row actions">
		<button class="btn red grow" onclick={generate}>🎲 Generate Encounter</button>
		<button class="btn ghost small" onclick={cleanup} title="Delete generated Pokémon that are not in a saved or active encounter and not owned by a player">🧹 Clean Up</button>
	</div>

	{#if noMatches}<p class="warn">No Pokémon matched those filters and budget. Try loosening them.</p>{/if}
	{#if message}<p class="note">{message}</p>{/if}

	{#if count > 0}
		<section class="sec result">
			<h3 class="px">Encounter <span class="badge" style:background={difficulty.color}>{difficulty.label}</span></h3>
			<ul class="results">
				{#each encounter as g, i (i)}
					<li>
						<img class="sprite" src={img(g)} alt={g.species.name} width="48" height="48" />
						<span class="name">{#if g.pinned}📌 {/if}{g.species.name}</span>
						<span class="sr">SR {srLabel(g.species.sr)}</span>
						<span>Lv {g.level}</span>
						<span>×{g.count}</span>
						{#if g.shiny}<span class="shiny" title="Shiny">✨×{g.shiny}</span>{/if}
						<span class="xp">{g.exp * g.count} XP</span>
					</li>
				{/each}
			</ul>
			<p>{count} Pokémon · {exp} XP of {budget} XP budget{#if totalShinies(encounter)} · {totalShinies(encounter)} shiny ✨{/if}</p>
			{#if count > ENCOUNTER_SIZE_LIMIT}<p class="warn">That is more than 20 Pokémon; consider using a Pokémon limit.</p>{/if}

			<label class="titlefield">Name <input bind:value={title} placeholder="e.g. Viridian Forest ambush" /></label>
			{#if playerTrainers.length}
				<fieldset class="who">
					<legend class="px">Players in this encounter</legend>
					{#each playerTrainers as t (t.id)}
						<label class="check"><input type="checkbox" bind:group={participants} value={t.id} /> {t.name} <small>({dmConsole.ownerName(t)})</small></label>
					{/each}
				</fieldset>
			{/if}
			<div class="row">
				<button class="btn mint" disabled={busy || !participants.length} onclick={() => save(true)} title={participants.length ? "" : "Tick the players taking part"}>▶ Send to players now</button>
				<button class="btn sky" disabled={busy} onclick={() => save(false)}>💾 Save for later</button>
				<button class="btn small" onclick={makeShiny} title="Turn one more random Pokémon in this encounter into a shiny">✨ Make One Shiny</button>
				<button class="btn small" onclick={generate}>🔄 Reroll</button>
				<button class="btn ghost small" onclick={() => { encounter = []; noMatches = false }}>✕ Clear</button>
			</div>
		</section>
	{/if}

	<section class="sec">
		<h3 class="px">Save as encounter table</h3>
		<div class="row">
			<input bind:value={tableName} placeholder="Route or area, e.g. Route 1" class="grow" />
			<button class="btn small" onclick={saveTable}>Save settings</button>
		</div>
		<p class="hint">Stores this whole form (party, filters, guaranteed Pokémon) under that name so you can roll it again any time.</p>
	</section>
</div>

<style>
	.gen { display: flex; flex-direction: column; gap: 12px; padding: 12px; }
	.sec { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 0; display: flex; align-items: center; gap: 8px; }
	.player, .pin { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
	.player input, .pin input[type="number"] { width: 64px; min-height: 34px; padding: 4px 6px; }
	.lbl, .name { min-width: 72px; font-weight: 700; }
	label { display: flex; align-items: center; gap: 6px; font-size: 14px; color: var(--g-muted); }
	.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
	.grid label { flex-direction: column; align-items: stretch; gap: 4px; }
	.inline { display: flex; gap: 6px; }
	.inline input { width: 70px; }
	.check { color: var(--g-text); }
	.hint { color: var(--g-muted); font-size: 12px; margin: 0; }
	.budget { margin: 0; }
	.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
	.grow { flex: 1; min-width: 160px; }
	.small { min-height: 34px; padding: 6px 10px; font-size: 8px; }
	.warn { margin: 0; padding: 8px 12px; border-radius: 4px; background: var(--g-red-dark); color: #fff; }
	.note { margin: 0; padding: 8px 12px; border-radius: 4px; background: var(--g-mint); color: #0d2a1e; }
	.badge { color: #fff; font-size: 8px; padding: 3px 6px; border-radius: 3px; }
	.results { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	.results li { display: flex; align-items: center; gap: 10px; padding: 2px 6px; background: var(--g-panel); border-radius: 4px; }
	.results img { width: 48px; height: 48px; }
	.results .name { flex: 1; }
	.sr, .xp { color: var(--g-muted); font-size: 13px; }
	.shiny { color: var(--g-gold); }
	.titlefield { flex-direction: column; align-items: stretch; }
	.who { border: 2px solid var(--g-line); border-radius: 4px; padding: 6px 10px; display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; }
	.who legend { font-size: 7px; color: var(--g-muted); padding: 0 4px; }
</style>
