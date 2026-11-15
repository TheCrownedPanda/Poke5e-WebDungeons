<script lang="ts">
	// NPC / wild trainer generator: name, trainer type, team size, level range → a full team + prize money.
	// (Not in the Tools module; follows Poke5e 2024 encounter rules: "Trainer Battles" and "Awarding Money".)
	import { game } from "../store.svelte"
	import { dmConsole } from "../console.svelte"
	import { encounterState as es } from "../encounters.svelte"
	import { repo } from "../repo"
	import { spriteOf } from "../gameData"
	import { buildNpcTeam, rollPrizeMoney, type NpcTeam } from "../tools/encounterBuild"
	import { TYPES } from "../tools/generator"
	import { friendlyError } from "../supabase"
	import { battle } from "../battle.svelte"

	let name = $state("")
	let trainerClass = $state("")
	let specialty = $state("")
	let teamSize = $state(3)
	let minLevel = $state(3)
	let maxLevel = $state(6)
	let biome = $state("")
	let team = $state<NpcTeam | null>(null)
	let prize = $state(0)
	let participants = $state<string[]>([])
	let busy = $state(false)
	let message = $state<string | null>(null)

	const playerTrainers = $derived(dmConsole.trainers.filter((t) => t.owner_id))
	const maxTeam = $derived(Math.min(6, game.settings.partySize))

	const generate = () => {
		message = null
		team = buildNpcTeam([...(game.data?.species.values() ?? [])], {
			name, specialty, teamSize: Math.min(teamSize, maxTeam), minLevel, maxLevel, biome, shinyOdds: game.settings.shinyOdds,
		})
		if (!team.pokemon.length) message = "No Pokémon fit that type and level range."
		prize = rollPrizeMoney(team.strongestLevel)
	}

	const save = async (launch: boolean) => {
		if (!team || !dmConsole.campaignId) return
		busy = true
		const full = [trainerClass.trim(), name.trim() || "Trainer"].filter(Boolean).join(" ")
		try {
			const npcId = await repo.createTrainer(dmConsole.campaignId, null, full)
			const r = await es.create({
				kind: "trainer", title: `Trainer battle · ${full}`, status: launch ? "active" : "draft", biome: biome || null,
				npc_trainer_id: npcId, prize_money: prize, participants: launch ? participants : [],
				config: { trainerClass, specialty, teamSize, minLevel, maxLevel, prizeDice: team.prizeDice },
			}, $state.snapshot(team.pokemon), npcId)
			message = r.error ?? (launch ? `${full} challenges ${participants.length} player${participants.length === 1 ? "" : "s"}!` : `${full} saved for later.`)
			if (!r.error) team = null
			if (!r.error && launch && r.id) await battle.open(r.id)
		} catch (e) {
			message = friendlyError(e)
		}
		busy = false
	}
</script>

<div class="npc">
	<div class="grid">
		<label>Name <input bind:value={name} placeholder="e.g. Joey" /></label>
		<label>Trainer type <input bind:value={trainerClass} placeholder="e.g. Youngster, Hiker, Gym Leader" /></label>
		<label>Specialty type <select bind:value={specialty}><option value="">Any</option>{#each TYPES as t (t)}<option value={t}>{t[0].toUpperCase() + t.slice(1)}</option>{/each}</select></label>
		<label>Habitat <select bind:value={biome}><option value="">Any</option>{#each game.data?.biomes ?? [] as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</select></label>
		<label>Team size <input type="number" min="1" max={maxTeam} bind:value={teamSize} /></label>
		<label>Levels <span class="inline"><input type="number" min="1" max="20" bind:value={minLevel} /> to <input type="number" min="1" max="20" bind:value={maxLevel} /></span></label>
	</div>
	<button class="btn red" onclick={generate}>🎲 Generate trainer</button>

	{#if message}<p class="note">{message}</p>{/if}

	{#if team && team.pokemon.length}
		<div class="team">
			<h3 class="px">{[trainerClass, name || "Trainer"].filter(Boolean).join(" ")}'s team</h3>
			<ul>
				{#each team.pokemon as p (p.id)}
					<li><img class="sprite" src={spriteOf(game.species(p.speciesId), p.shiny)} alt="" width="48" height="48" /> {game.species(p.speciesId)?.name}{p.shiny ? " ✨" : ""} <span class="lv px">Lv{p.level}</span></li>
				{/each}
			</ul>
			<p class="prize">Prize money: <b>₽{prize.toLocaleString()}</b> <small>({team.prizeDice})</small> <button class="btn ghost small" onclick={() => prize = rollPrizeMoney(team!.strongestLevel)}>Reroll</button></p>
			{#if playerTrainers.length}
				<fieldset class="who">
					<legend class="px">Players in this battle</legend>
					{#each playerTrainers as t (t.id)}<label><input type="checkbox" bind:group={participants} value={t.id} /> {t.name}</label>{/each}
				</fieldset>
			{/if}
			<div class="row">
				<button class="btn mint" disabled={busy || !participants.length} onclick={() => save(true)}>▶ Challenge now</button>
				<button class="btn sky" disabled={busy} onclick={() => save(false)}>💾 Save for later</button>
				<button class="btn small" onclick={generate}>🔄 Reroll team</button>
			</div>
		</div>
	{/if}
</div>

<style>
	.npc { display: flex; flex-direction: column; gap: 10px; padding: 12px; }
	.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
	label { display: flex; flex-direction: column; gap: 4px; font-size: 14px; color: var(--g-muted); }
	.inline { display: flex; align-items: center; gap: 6px; }
	.inline input { width: 70px; }
	.team { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
	h3 { font-size: 9px; color: var(--g-muted); margin: 0; text-transform: uppercase; }
	ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
	li { display: flex; align-items: center; gap: 4px; padding: 2px 10px 2px 2px; background: var(--g-panel); border-radius: 4px; }
	li img { width: 48px; height: 48px; }
	.lv { font-size: 8px; color: var(--g-gold); }
	.prize { margin: 0; }
	.who { border: 2px solid var(--g-line); border-radius: 4px; padding: 6px 10px; display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; }
	.who label { flex-direction: row; align-items: center; color: var(--g-text); }
	.who legend { font-size: 7px; color: var(--g-muted); padding: 0 4px; }
	.row { display: flex; gap: 8px; flex-wrap: wrap; }
	.small { min-height: 32px; padding: 6px 10px; font-size: 8px; }
	.note { margin: 0; padding: 8px 12px; border-radius: 4px; background: var(--g-panel-3); }
</style>
