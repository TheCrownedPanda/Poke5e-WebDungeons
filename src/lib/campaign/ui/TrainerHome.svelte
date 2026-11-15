<script lang="ts">
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import DmTools from "./DmTools.svelte"

	let biome = $state("forest")
	let level = $state(2)
	let editingName = $state(false)
	let name = $state("")

	let lead = $derived(game.party[0])
	let leadSpecies = $derived(lead ? game.species(lead.speciesId) : undefined)
	let recent = $derived([...game.log].reverse().slice(0, 8))
</script>

<section class="home">
	<div class="card panel">
		<div class="avatar">
			{#if lead}<img class="sprite" src={spriteOf(leadSpecies, lead.shiny)} alt="" width="96" height="96" />{/if}
		</div>
		<div class="who">
			{#if editingName}
				<form onsubmit={(e) => { e.preventDefault(); game.rename(name); editingName = false }}>
					<!-- svelte-ignore a11y_autofocus -->
					<input bind:value={name} maxlength="24" autofocus aria-label="Trainer name" onblur={() => { game.rename(name); editingName = false }} />
				</form>
			{:else}
				<button class="name" onclick={() => { name = game.trainer?.name ?? ""; editingName = true }} title="Rename">{game.trainer?.name}</button>
			{/if}
			<p class="px meta">Trainer Lv {game.trainer?.level} · ₽{game.trainer?.money.toLocaleString()}</p>
			<p class="px meta">Dex {game.trainer?.pokedex.caught.length} caught / {game.trainer?.pokedex.seen.length} seen</p>
		</div>
	</div>

	{#if game.isDm}
	<DmTools />
	<div class="panel explore">
		<h2 class="panel-title">Encounter <span class="tag">DM preview</span></h2>
		<p class="hint">Runs on {game.trainer?.name}'s team. Catches are saved to their trainer. Sending encounters to players' screens comes with the encounter tools.</p>
		<form class="controls" onsubmit={(e) => { e.preventDefault(); game.startWildEncounter(biome, level) }}>
			<label>
				<span class="px">Habitat</span>
				<select bind:value={biome}>
					<option value="">Anywhere</option>
					{#each game.data?.biomes ?? [] as b (b.id)}<option value={b.id}>{b.name}</option>{/each}
				</select>
			</label>
			<label>
				<span class="px">Level</span>
				<input type="number" min="1" max="20" bind:value={level} />
			</label>
			<button class="btn red go" type="submit">Go!</button>
		</form>
	</div>
	{:else}
	<div class="panel explore">
		<h2 class="panel-title">Encounter</h2>
		<p class="hint waiting">Waiting for your DM… Wild Pokémon and trainer battles they start will appear here.</p>
	</div>
	{/if}

	<div class="panel journal">
		<h2 class="panel-title">Journal</h2>
		<ul class="scroll">
			{#each recent as line, i (i)}<li>{line}</li>{:else}<li class="muted">Nothing yet. Your adventure starts here.</li>{/each}
		</ul>
	</div>
</section>

<style>
	.home { display: flex; flex-direction: column; gap: 14px; min-height: 0; height: 100%; }
	.card { display: flex; gap: 14px; align-items: center; padding: 14px; background: linear-gradient(135deg, #2b2246, var(--g-panel) 60%); }
	.avatar { width: 96px; height: 96px; flex: none; border-radius: 50%; background: radial-gradient(circle, rgb(255 255 255 / 0.15), transparent 70%); border: 2px solid var(--g-line); display: grid; place-items: center; overflow: hidden; }
	.who { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
	.name { all: unset; cursor: text; font-size: 22px; font-weight: 800; }
	.name:hover { text-decoration: underline dotted; }
	.meta { margin: 0; font-size: 8px; color: var(--g-muted); }

	.explore .hint { margin: 10px 12px 0; color: var(--g-muted); font-size: 13px; }
	.tag { font-size: 7px; color: var(--g-gold); }
	.controls { display: flex; gap: 10px; padding: 12px; align-items: flex-end; flex-wrap: wrap; }
	.controls label { display: flex; flex-direction: column; gap: 6px; }
	.controls label span { font-size: 8px; color: var(--g-muted); }
	.controls input { width: 80px; }
	.go { flex: 1; min-width: 100px; }

	.waiting { padding-bottom: 14px; }
	.journal { flex: 1; min-height: 120px; display: flex; flex-direction: column; }
	.journal ul { list-style: none; margin: 0; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
	.muted { color: var(--g-muted); }
</style>
