<script lang="ts">
	// In-window popups for Pokédex entries, items (with Use), moves and abilities, plus the in-app reference overlay.
	import { popup } from "../popup.svelte"
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import { itemEffect } from "../items"
	import { damageDiceAtLevel } from "../rules"
	import { srLabel } from "../tools/generator"
	import { typeColor } from "./types"
	import HpBar from "./HpBar.svelte"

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
	let levelMoves = $derived(species ? Object.entries(species.moves)
		.filter(([k]) => k === "start" || /^level\d+$/.test(k))
		.map(([k, ids]) => ({ label: k === "start" ? "Start" : `Lv ${k.slice(5)}`, ids: ids as string[] })) : [])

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
	const moveName = (id: string) => game.data?.moves.get(id)?.name ?? id
	const abilityName = (id: string) => game.data?.abilities.get(id)?.name ?? id
</script>

<dialog bind:this={dialog} class="info" class:wide={current?.kind === "reference"} onclose={() => popup.close()} aria-label="Details">
	{#if current}
		<header>
			{#if popup.stack.length > 1}<button class="btn ghost sm" onclick={() => popup.back()} aria-label="Back">◀</button>{/if}
			<h2 class="px">
				{#if species}{seen ? species.name : "???"}{:else if item}{item.name}{:else if move}{move.name}{:else if ability}{ability.name}{:else if current.kind === "reference"}{current.title}{/if}
			</h2>
			<button class="btn ghost sm" onclick={() => popup.close()} aria-label="Close">✕</button>
		</header>

		<div class="body scroll">
			{#if current.kind === "reference"}
				<iframe src={current.path} title={current.title}></iframe>
			{:else if species}
				<div class="sp-head" style:--type={typeColor(species.type[0])}>
					<img class="art" class:unseen={!seen} src={species.media.main ?? spriteOf(species, false)} alt="" width="160" height="160" />
					<div>
						<p class="px num">#{String(species.number).padStart(3, "0")}</p>
						{#if seen}
							<p class="types">{#each species.type as t (t)}<span class="chip" style:background={typeColor(t)}>{t}</span> {/each}</p>
							<p class="state">{dex.caught.includes(species.id) ? "● Caught" : "Seen"}</p>
						{:else}
							<p class="muted">Not seen yet.</p>
						{/if}
					</div>
				</div>
				{#if seen}
					<dl class="facts">
						<dt class="px">SR</dt><dd>{srLabel(species.sr)}</dd>
						<dt class="px">Min Lv</dt><dd>{species.minLevel}</dd>
						<dt class="px">Size</dt><dd>{species.size}</dd>
						<dt class="px">AC</dt><dd>{species.ac}</dd>
						<dt class="px">HP</dt><dd>{species.hp} ({species.hitDice})</dd>
						<dt class="px">Speed</dt><dd>{species.speed.map((s) => `${s.value}ft ${s.type}`).join(", ")}</dd>
						{#if species.habitat}<dt class="px">Habitat</dt><dd>{species.habitat.biomes.map((b) => game.data?.biomes.find((x) => x.id === b)?.name ?? b).join(", ")}</dd>
						<dt class="px">Region</dt><dd>{species.habitat.nativeRegion}{species.habitat.regions.length ? ` (found in ${species.habitat.regions.join(", ")})` : ""}</dd>{/if}
					</dl>
					<div class="attrs">{#each Object.entries(species.attributes) as [k, v] (k)}<span><b class="px">{k}</b>{v}</span>{/each}</div>
					<h3 class="px">Abilities</h3>
					<p class="links">{#each species.abilities as a (a.id)}<button class="link" onclick={() => popup.open({ kind: "ability", id: a.id })}>{abilityName(a.id)}{a.hidden ? " (hidden)" : ""}</button>{/each}</p>
					<h3 class="px">Moves by level</h3>
					{#each levelMoves as row (row.label)}
						<p class="links"><span class="lv px">{row.label}</span>{#each row.ids as id (id)}<button class="link" onclick={() => popup.open({ kind: "move", id })}>{moveName(id)}</button>{/each}</p>
					{/each}
				{/if}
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
		max-height: calc(100dvh - 24px);
		padding: 0;
		color: var(--g-text);
		background: var(--g-panel);
		border: 2px solid var(--g-edge);
		box-shadow: 0 0 0 2px var(--g-line), 0 12px 40px rgb(0 0 0 / 0.6);
		border-radius: 8px;
		flex-direction: column;
	}
	.info.wide { width: min(1100px, calc(100vw - 24px)); height: calc(100dvh - 24px); }
	.info[open] { display: flex; }
	.info::backdrop { background: rgb(5 6 12 / 0.7); }
	header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 2px solid var(--g-edge); }
	h2 { flex: 1; font-size: 12px; margin: 0; }
	.sm { min-height: 34px; min-width: 34px; padding: 4px 8px; }
	.body { padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; flex: 1; }
	iframe { width: 100%; height: 100%; min-height: 70vh; border: 0; background: #fff; border-radius: 4px; }
	.sp-head { display: flex; gap: 12px; align-items: center; background: linear-gradient(135deg, color-mix(in srgb, var(--type) 35%, var(--g-panel-2)), var(--g-panel-2)); border-radius: 6px; padding: 8px; }
	.art { width: 140px; height: 140px; object-fit: contain; }
	.art.unseen { filter: brightness(0) opacity(0.6); }
	.num { font-size: 9px; color: var(--g-muted); margin: 0 0 6px; }
	.types { margin: 0; display: flex; gap: 4px; }
	.state { margin: 6px 0 0; color: var(--g-red); }
	.muted { color: var(--g-muted); margin: 0; }
	.facts { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0; }
	.facts dt { font-size: 8px; color: var(--g-muted); text-transform: uppercase; align-self: center; }
	.facts dd { margin: 0; text-transform: capitalize; }
	.attrs { display: grid; grid-template-columns: repeat(6, 1fr); gap: 4px; }
	.attrs span { display: flex; flex-direction: column; align-items: center; background: var(--g-panel-2); border-radius: 4px; padding: 4px; }
	.attrs b { font-size: 7px; color: var(--g-muted); text-transform: uppercase; font-weight: normal; }
	h3 { font-size: 9px; color: var(--g-muted); text-transform: uppercase; margin: 6px 0 0; }
	.links { display: flex; flex-wrap: wrap; gap: 4px 6px; margin: 0; align-items: center; }
	.lv { font-size: 7px; color: var(--g-gold); min-width: 40px; }
	.link { all: unset; cursor: pointer; color: var(--g-sky); padding: 2px 4px; border-radius: 3px; }
	.link:hover, .link:focus-visible { background: var(--g-panel-3); }
	.it-head { display: flex; align-items: center; gap: 12px; }
	.it-head p { margin: 0 0 4px; }
	.qty { margin-left: auto !important; color: var(--g-gold); font-size: 12px; }
	.use { display: flex; flex-direction: column; gap: 8px; padding: 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 6px; }
	.use label { display: flex; flex-direction: column; gap: 4px; color: var(--g-muted); font-size: 14px; }
	.note { margin: 0; padding: 6px 10px; background: var(--g-mint); color: #0d2a1e; border-radius: 4px; }
	p { margin: 0; }
</style>
