<script lang="ts">
	import type { CampaignSettingsRow } from "../console.svelte"
	import { game } from "../store.svelte"

	let { initial, onsave }: { initial: CampaignSettingsRow, onsave: (s: CampaignSettingsRow) => void } = $props()
	// Editable copy; the parent remounts this form (keyed) when the campaign changes.
	// svelte-ignore state_referenced_locally
	let settings = $state<CampaignSettingsRow>({ ...initial })
</script>

<form onsubmit={(e) => { e.preventDefault(); onsave({ ...settings }) }}>
	<label><span class="px">Party size</span><input type="number" min="1" max="12" bind:value={settings.partySize} /></label>
	<label><span class="px">PC box size</span><input type="number" min="6" max="60" bind:value={settings.boxSize} /></label>
	<label><span class="px">Starting money</span><input type="number" min="0" bind:value={settings.startingMoney} /></label>
	<label><span class="px">Shiny odds 1 in</span><input type="number" min="1" bind:value={settings.shinyOdds} /></label>
	<label><span class="px">Trainers level by</span>
		<select bind:value={settings.trainerLeveling}>
			<option value="pokemon-levels">Total Pokémon levels</option><option value="pokedex">Pokédex entries</option><option value="milestone">Milestones (DM)</option>
		</select>
	</label>
	<label><span class="px">Players see others</span>
		<select bind:value={settings.playerVisibility}>
			<option value="summary">Summary (party)</option><option value="full">Full sheets</option><option value="none">Nothing</option>
		</select>
	</label>
	{#if settings.trainerLeveling === "milestone"}
		<label class="check"><input type="checkbox" bind:checked={settings.milestoneUnlocked} /> <span>Players can level up their trainer</span></label>
		<label><span class="px">…up to level</span><input type="number" min="2" max="20" bind:value={settings.milestoneLevel} /></label>
		<label><span class="px">…and their Pokémon up to level (blank = by EXP)</span><input type="number" min="2" max="20" bind:value={settings.pokemonMilestoneLevel} /></label>
	{/if}
	<label class="check"><input type="checkbox" checked={settings.explore !== false} onchange={(e) => settings.explore = e.currentTarget.checked} /> <span>Players can go exploring (random paths, battles that run themselves)</span></label>
	{#if settings.explore !== false}
		<label><span class="px">Explore: steps per journey (blank = no limit)</span><input type="number" min="1" max="200" value={settings.exploreSteps ?? ""} oninput={(e) => settings.exploreSteps = e.currentTarget.value === "" ? null : Math.max(1, Math.min(200, Number(e.currentTarget.value)))} /></label>
		<fieldset class="biomes">
			<legend class="px">Explore: where players may go (none ticked = anywhere)</legend>
			{#each game.data?.biomes ?? [] as b (b.id)}
				<label class="chip"><input type="checkbox" checked={settings.exploreBiomes?.includes(b.id) ?? false}
					onchange={(e) => settings.exploreBiomes = e.currentTarget.checked ? [...(settings.exploreBiomes ?? []), b.id] : (settings.exploreBiomes ?? []).filter((x) => x !== b.id)} /> {b.name}</label>
			{/each}
		</fieldset>
	{/if}
	<label class="check"><input type="checkbox" bind:checked={settings.tradeApproval} /> <span>Trades between players need my approval</span></label>
	<label class="check"><input type="checkbox" bind:checked={settings.includeFakemon} /> <span>Include Fakémon in encounters</span></label>
	<button class="btn red">Save settings</button>
</form>

<style>
	form { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 12px; }
	label { display: flex; flex-direction: column; gap: 6px; }
	label span { font-size: 7px; color: var(--g-muted); text-transform: uppercase; }
	.btn, .check { grid-column: 1 / -1; }
	.biomes { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 4px 12px; border: 2px solid var(--g-line); border-radius: 4px; padding: 6px 10px; margin: 0; }
	.biomes legend { font-size: 7px; color: var(--g-muted); text-transform: uppercase; padding: 0 4px; }
	.biomes .chip { flex-direction: row; align-items: center; gap: 4px; font-size: 13px; }
	.check { flex-direction: row; align-items: center; }
	.check span { font-size: 13px; text-transform: none; color: var(--g-text); }
</style>
