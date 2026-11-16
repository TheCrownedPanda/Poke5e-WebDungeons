<script lang="ts">
	// In-window popups for Pokédex entries, items (with Use), moves and abilities, plus the in-app reference overlay.
	import { popup } from "../popup.svelte"
	import { game } from "../store.svelte"
	import { itemEffect } from "../items"
	import { damageDiceAtLevel } from "../rules"
	import { typeColor } from "./types"
	import HpBar from "./HpBar.svelte"
	import SpeciesEntry from "./SpeciesEntry.svelte"
	import { dexLabel } from "../tools/pokedex"

	let dialog: HTMLDialogElement
	let current = $derived(popup.current)

	$effect(() => {
		if (current && dialog && !dialog.open) dialog.showModal()
		if (!current && dialog?.open) dialog.close()
	})

	// ---- species
	let species = $derived(current?.kind === "species" ? game.species(current.id) : undefined)
	let dex = $derived(game.trainer?.pokedex ?? { seen: [], caught: [] })
	let seen = $derived(!!species && (game.isDm || dex.seen.includes(species.id) || dex.caught.includes(species.id)))

	// ---- item
	let item = $derived(current?.kind === "item" ? game.data?.items.get(current.id) : undefined)
	let owned = $derived(item ? game.trainer?.inventory.find((i) => i.itemId === item!.id)?.quantity ?? 0 : 0)
	let fx = $derived(itemEffect(item))
	let target = $state("")
	let heal = $state<number | null>(null)
	let useMsg = $state<string | null>(null)
	let busy = $state(false)
	$effect(() => {
		void current
		target = game.party[0]?.id ?? ""
		heal = null
		useMsg = null
	})
	const use = async () => {
		if (!item) return
		busy = true
		// in battle: using an item spends the Pokémon's action (or bonus action / reaction if the item says so)
		const before = current?.kind === "item" ? current.beforeUse : undefined
		if (before) {
			const err = await before()
			if (err) { useMsg = err; busy = false; return }
		}
		const t = fx.targetsPokemon ? target : null
		const p = t ? game.trainer?.pokemon[t] : undefined
		const amount = fx.healFixed === "full" ? (p?.hp.max ?? 0) : fx.healFixed ?? (fx.healDice ? heal ?? 0 : 0)
		const r = await game.useItem(item.id, t, amount, fx.cures === "all" ? ["*"] : fx.cures, fx.revive)
		busy = false
		useMsg = r ?? `Used ${item.name}${p ? ` on ${game.pokemonName(p)}` : ""}.`
	}

	// ---- move / ability
	let move = $derived(current?.kind === "move" ? game.data?.moves.get(current.id) : undefined)
	let ability = $derived(current?.kind === "ability" ? game.data?.abilities.get(current.id) : undefined)
</script>

<dialog bind:this={dialog} class="info" class:wide={current?.kind === "reference"} class:tall={current?.kind === "species"} onclose={() => popup.close()} aria-label="Details">
	{#if current}
		<header>
			{#if popup.stack.length > 1}<button class="btn ghost sm" onclick={() => popup.back()} aria-label="Back">◀</button>{/if}
			<h2 class="px">
				{#if species}{seen ? species.name : `#${dexLabel(species)} ???`}{:else if item}{item.name}{:else if move}{move.name}{:else if ability}{ability.name}{:else if current.kind === "reference"}{current.title}{/if}
			</h2>
			<button class="btn ghost sm" onclick={() => popup.close()} aria-label="Close">✕</button>
		</header>

		<div class="body scroll">
			{#if current.kind === "reference"}
				<iframe src={current.path} title={current.title}></iframe>
			{:else if species}
				<SpeciesEntry id={species.id} />
			{:else if item}
				<div class="it-head">
					<img class="sprite" src={item.media?.sprite ?? "/missingno.png"} alt="" width="48" height="48" />
					<div><p class="chip" style:background="var(--g-panel-3)">{item.type}</p>{#if item.cost}<p class="muted">₽{item.cost.toLocaleString()}</p>{/if}</div>
					{#if owned}<p class="px qty">×{owned}</p>{/if}
				</div>
				{#each item.description as d, i (i)}<p>{d}</p>{/each}
				{#if owned && (current as { usable?: boolean }).usable !== false}
					<section class="use">
						{#if fx.isBall}
							<p class="muted">Throw it at a wild Pokémon from the battle screen (Bag → ball).</p>
						{:else}
							{#if fx.targetsPokemon}
								<label>On <select bind:value={target}>
									{#each game.party as p (p.id)}<option value={p.id}>{game.pokemonName(p)} ({p.hp.current}/{p.hp.max} HP{p.status.length ? `, ${p.status.join(", ")}` : ""})</option>{/each}
								</select></label>
								{#if target && game.trainer?.pokemon[target]}<HpBar current={game.trainer.pokemon[target].hp.current} max={game.trainer.pokemon[target].hp.max} />{/if}
							{/if}
							{#if fx.healDice}
								<label>Roll {fx.healDice} at the table — HP restored <input type="number" min="0" bind:value={heal} inputmode="numeric" /></label>
							{:else if fx.healFixed}
								<p class="muted">Restores {fx.healFixed === "full" ? "all" : fx.healFixed} HP.</p>
							{/if}
							{#if fx.cures === "all"}<p class="muted">Cures all status conditions.</p>{:else if fx.cures.length}<p class="muted">Cures {fx.cures.join(", ")}.</p>{/if}
							<button class="btn mint" disabled={busy || (fx.targetsPokemon && !target) || (!!fx.healDice && heal == null)} onclick={use}>Use {item.name}</button>
						{/if}
						{#if useMsg}<p class="note">{useMsg}</p>{/if}
					</section>
				{/if}
			{:else if move}
				<p class="types"><span class="chip" style:background={typeColor(move.type)}>{move.type}</span></p>
				<dl class="facts">
					<dt class="px">Power</dt><dd>{(Array.isArray(move.power) ? move.power : [move.power]).join(", ").toUpperCase()}</dd>
					<dt class="px">Time</dt><dd>{move.time}</dd>
					<dt class="px">PP</dt><dd>{move.pp}</dd>
					<dt class="px">Range</dt><dd>{move.range}</dd>
					<dt class="px">Duration</dt><dd>{move.duration}</dd>
					{#if move.damage?.dice}<dt class="px">Damage</dt><dd>{[1, 5, 10, 17].map((l) => `Lv${l}: ${damageDiceAtLevel(move!, l)}`).join(" · ")}</dd>{/if}
				</dl>
				{#each move.description as d, i (i)}<p>{d}</p>{/each}
			{:else if ability}
				<p>{ability.description}</p>
			{/if}
		</div>
	{/if}
</dialog>

<style>
	.info {
		width: min(560px, calc(100vw - 24px));
		max-height: calc(100vh - 24px);
		max-height: calc(100dvh - 24px);
		padding: 0;
		color: var(--g-text);
		background: var(--g-panel);
		border: 2px solid var(--g-edge);
		box-shadow: 0 0 0 2px var(--g-line), 0 12px 40px rgb(0 0 0 / 0.6);
		border-radius: 8px;
		flex-direction: column;
	}
	.info.wide { width: min(1100px, calc(100vw - 24px)); height: calc(100vh - 24px); height: calc(100dvh - 24px); }
	/* Pokédex entries never collapse to just the title bar (older Safari sized a flex: 1 body to zero) */
	.info.tall { height: min(900px, calc(100vh - 24px)); height: min(900px, calc(100dvh - 24px)); }
	.info[open] { display: flex; }
	.info::backdrop { background: rgb(5 6 12 / 0.7); }
	header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 2px solid var(--g-edge); }
	h2 { flex: 1; font-size: 12px; margin: 0; }
	.sm { min-height: 34px; min-width: 34px; padding: 4px 8px; }
	.body { padding: 12px; overflow-y: auto; -webkit-overflow-scrolling: touch; display: flex; flex-direction: column; gap: 10px; flex: 1 1 auto; min-height: 0; }
	iframe { width: 100%; height: 100%; min-height: 70vh; border: 0; background: #fff; border-radius: 4px; }
	.muted { color: var(--g-muted); margin: 0; }
	.it-head { display: flex; align-items: center; gap: 12px; }
	.it-head p { margin: 0 0 4px; }
	.qty { margin-left: auto !important; color: var(--g-gold); font-size: 12px; }
	.use { display: flex; flex-direction: column; gap: 8px; padding: 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; }
	.use label { display: flex; flex-direction: column; gap: 4px; color: var(--g-muted); font-size: 14px; }
	.note { margin: 0; padding: 6px 10px; background: var(--g-mint); color: #0d2a1e; border-radius: 4px; }
	p { margin: 0; }
</style>
