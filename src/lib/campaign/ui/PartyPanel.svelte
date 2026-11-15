<script lang="ts">
	import { game } from "../store.svelte"
	import { battle } from "../battle.svelte"
	import type { OwnedPokemon } from "../types"
	import PokemonSlot from "./PokemonSlot.svelte"
	import { DRAG_TYPE, startDrag, readDrag } from "./drag"

	let { onselect }: { onselect: (p: OwnedPokemon) => void } = $props()
	let dropIndex = $state<number | null>(null)
	/** Arrange mode: ▲/▼ buttons (touch screens can't drag). The order is the player's choice; nothing is auto-sent. */
	let arranging = $state(false)
	const shift = (p: OwnedPokemon, i: number, by: number) => game.move(p.id, { area: "party" }, i + by)

	const drop = (e: DragEvent, index: number) => {
		e.preventDefault()
		const id = readDrag(e)
		dropIndex = null
		if (id) game.move(id, { area: "party" }, index)
	}
	const over = (e: DragEvent, index: number) => {
		if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return
		e.preventDefault()
		dropIndex = index
	}
	let empties = $derived(Math.max(0, game.partyLimit - game.party.length))
</script>

<section class="panel party" aria-label="Party">
	<h2 class="panel-title">Party <span>{game.party.length}/{game.partyLimit}</span>
		{#if game.party.length > 1}<button class="btn ghost arr" class:on={arranging} onclick={() => arranging = !arranging} aria-pressed={arranging}>{arranging ? "Done" : "Arrange"}</button>{/if}
	</h2>
	<ol class="list scroll">
		{#each game.party as p, i (p.id)}
			<li
				class:drop-before={dropIndex === i}
				ondragover={(e) => over(e, i)}
				ondragleave={() => dropIndex = null}
				ondrop={(e) => drop(e, i)}
			>
				<PokemonSlot pokemon={p} active={!!battle.current && Object.values(battle.current.active).flat().includes(p.id)} {onselect} ondragstart={startDrag} />
				{#if i === 0 && game.party.length > 1}<span class="lead px" title="First in your party order">Lead</span>{/if}
				{#if arranging}
					<span class="order">
						<button class="btn ghost" disabled={i === 0} onclick={() => shift(p, i, -1)} aria-label="Move {game.pokemonName(p)} up">▲</button>
						<button class="btn ghost" disabled={i === game.party.length - 1} onclick={() => shift(p, i, 1)} aria-label="Move {game.pokemonName(p)} down">▼</button>
					</span>
				{/if}
			</li>
		{/each}
		{#each Array.from({ length: empties }, (_v, n) => n) as i (i)}
			<li
				class="empty"
				class:drop-before={dropIndex === game.party.length + i}
				ondragover={(e) => over(e, game.party.length + i)}
				ondragleave={() => dropIndex = null}
				ondrop={(e) => drop(e, game.party.length)}
			>
				<span class="ball" aria-hidden="true"></span>
				<span class="px">Empty</span>
			</li>
		{/each}
	</ol>
	<div class="actions">
		<button class="btn mint" disabled={!game.party.length} onclick={() => game.healAll()}>Heal all</button>
	</div>
</section>

<style>
	.party { display: flex; flex-direction: column; min-height: 0; }
	.list { list-style: none; margin: 0; padding: 10px; display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; }
	li { position: relative; display: flex; gap: 6px; align-items: stretch; }
	li > :global(.slot) { flex: 1; min-width: 0; }
	.panel-title { display: flex; align-items: center; gap: 8px; }
	.arr { margin-left: auto; min-height: 28px; padding: 2px 8px; font-size: 7px; }
	.arr.on { background: var(--g-gold); color: #111; }
	.lead { position: absolute; top: -4px; left: 6px; z-index: 2; font-size: 6px; padding: 2px 5px; border-radius: 3px; background: var(--g-gold); color: #111; pointer-events: none; }
	.order { display: flex; flex-direction: column; gap: 4px; }
	.order .btn { flex: 1; min-height: 32px; min-width: 40px; padding: 0 8px; font-size: 12px; }
	li.drop-before::before {
		content: "";
		position: absolute;
		left: 0; right: 0; top: -5px;
		height: 3px;
		background: var(--g-gold);
		border-radius: 2px;
	}
	.empty {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 72px;
		padding: 0 14px;
		border: 2px dashed var(--g-line);
		border-radius: 6px;
		color: var(--g-muted);
		font-size: 9px;
	}
	.ball {
		width: 22px; height: 22px; border-radius: 50%;
		background: linear-gradient(var(--g-line) 0 45%, var(--g-edge) 45% 55%, var(--g-panel-3) 55%);
		border: 2px solid var(--g-edge);
		opacity: 0.6;
	}
	.actions { padding: 0 10px 10px; display: flex; gap: 8px; }
	.actions .btn { flex: 1; }
</style>
