<script lang="ts">
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import type { OwnedPokemon } from "../types"
	import HpBar from "./HpBar.svelte"
	import { typeColor } from "./types"
	import { canLevelUp } from "../levelup"

	let {
		pokemon, compact = false, active = false, onselect, ondragstart,
	}: {
		pokemon: OwnedPokemon,
		compact?: boolean,
		active?: boolean,
		onselect?: (p: OwnedPokemon) => void,
		ondragstart?: (e: DragEvent, p: OwnedPokemon) => void,
	} = $props()

	let species = $derived(game.species(pokemon.speciesId))
	let fainted = $derived(pokemon.hp.current === 0)
</script>

<button
	class="slot"
	class:compact
	class:active
	class:fainted
	draggable="true"
	ondragstart={(e) => ondragstart?.(e, pokemon)}
	onclick={() => onselect?.(pokemon)}
	title={game.pokemonName(pokemon)}
	style:--type={typeColor(species?.type[0] ?? "normal")}
>
	<span class="portrait">
		<img class="sprite" src={spriteOf(species, pokemon.shiny)} alt="" width="96" height="96" loading="lazy" />
		{#if pokemon.shiny}<span class="shiny" aria-label="Shiny">★</span>{/if}
		{#if canLevelUp(pokemon)}<span class="lvup px" title="Ready to level up">▲</span>{/if}
	</span>
	{#if compact}
		<span class="lv px">{pokemon.level}</span>
	{:else}
		<span class="info">
			<span class="row">
				<span class="name">{game.pokemonName(pokemon)}</span>
				<span class="lv px">Lv{pokemon.level}</span>
			</span>
			<HpBar current={pokemon.hp.current} max={pokemon.hp.max} />
			{#if pokemon.status.length}<span class="status px">{pokemon.status.join(" ")}</span>{/if}
		</span>
	{/if}
</button>

<style>
	.slot {
		all: unset;
		box-sizing: border-box;
		cursor: pointer;
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 6px 10px 6px 6px;
		background: linear-gradient(90deg, color-mix(in srgb, var(--type) 26%, var(--g-panel-2)), var(--g-panel-2) 60%);
		border: 2px solid var(--g-edge);
		border-radius: 6px;
		box-shadow: var(--g-bevel);
		color: var(--g-text);
		position: relative;
	}
	.slot:hover { filter: brightness(1.12); }
	.slot:focus-visible { outline: 2px solid var(--g-gold); outline-offset: 2px; }
	.slot.active { box-shadow: 0 0 0 2px var(--g-gold), var(--g-bevel); }
	.slot.fainted { filter: grayscale(0.85) brightness(0.8); }

	.portrait {
		position: relative;
		width: 56px;
		height: 56px;
		flex: none;
		display: grid;
		place-items: center;
		background: radial-gradient(circle, rgb(255 255 255 / 0.12), transparent 70%);
	}
	.portrait img { width: 64px; height: 64px; }
	.shiny { position: absolute; top: -2px; right: -2px; color: var(--g-gold); font-size: 14px; text-shadow: 0 0 6px var(--g-gold); }

	.lvup { position: absolute; bottom: 0; left: 0; font-size: 8px; color: #10121b; background: var(--g-gold); border-radius: 3px; padding: 2px 3px; animation: blink 0.8s steps(2) infinite; }
	@keyframes blink { 50% { opacity: 0.4; } }
	@media (prefers-reduced-motion: reduce) { .lvup { animation: none; } }
	.info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
	.row { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; }
	.name { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.lv { font-size: 9px; color: var(--g-gold); flex: none; }
	.status { font-size: 7px; color: var(--g-violet); text-transform: uppercase; }

	.compact {
		flex-direction: column;
		gap: 0;
		padding: 4px;
		aspect-ratio: 1;
		justify-content: center;
		background: color-mix(in srgb, var(--type) 18%, var(--g-panel-2));
	}
	.compact .portrait { width: 100%; height: auto; aspect-ratio: 1; }
	.compact .portrait img { width: 100%; height: auto; }
	.compact .lv { position: absolute; bottom: 3px; right: 4px; font-size: 7px; }
</style>
