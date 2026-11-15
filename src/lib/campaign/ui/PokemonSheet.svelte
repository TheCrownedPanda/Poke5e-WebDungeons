<script lang="ts">
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import { ATTRIBUTES, modifier, moveSummary, proficiencyBonus } from "../rules"
	import type { OwnedPokemon } from "../types"
	import HpBar from "./HpBar.svelte"
	import { typeColor } from "./types"
	import { Url } from "$lib/site/url"
	import { canLevelUp, expNeeded } from "../levelup"
	import LevelUpDialog from "./LevelUpDialog.svelte"

	let { pokemonId, onclose }: { pokemonId: string, onclose: () => void } = $props()

	let dialog: HTMLDialogElement
	let p = $derived<OwnedPokemon | undefined>(game.trainer?.pokemon[pokemonId])
	let species = $derived(p ? game.species(p.speciesId) : undefined)
	let ability = $derived(p ? game.data?.abilities.get(p.abilityId) : undefined)
	let inParty = $derived(game.trainer?.party.includes(pokemonId) ?? false)
	let leveling = $state(false)
	let nickname = $derived(p?.nickname ?? "")

	$effect(() => {
		dialog?.showModal()
	})

	const saveNickname = () => {
		if (p && (nickname.trim() || null) !== p.nickname) game.updatePokemon({ ...p, nickname: nickname.trim() || null }, `Renamed ${species?.name} to ${nickname.trim() || species?.name}.`)
	}
	const sign = (n: number) => n >= 0 ? `+${n}` : `${n}`
</script>

<dialog bind:this={dialog} class="sheet game-dialog" onclose={() => { if (!leveling) onclose() }} aria-label="Pokémon summary">
	{#if p && species}
		<header style:--type={typeColor(species.type[0])}>
			<div class="art">
				<img class="sprite" src={spriteOf(species, p.shiny)} alt={species.name} width="96" height="96" />
			</div>
			<div class="id">
				<label class="nick">
					<span class="sr-only">Nickname</span>
					<input bind:value={nickname} placeholder={species.name} onblur={saveNickname} onkeydown={(e) => e.key === "Enter" && saveNickname()} maxlength="24" />
				</label>
				<p class="species px">
					<a href={Url.pokemon(species.id)} target="_blank" rel="noreferrer">#{String(species.number).padStart(3, "0")} {species.name}</a>
					{#if p.shiny}<span class="shiny">★ Shiny</span>{/if}
				</p>
				<p class="types">{#each species.type as t (t)}<span class="chip" style:background={typeColor(t)}>{t}</span> {/each}</p>
			</div>
			<button class="btn ghost close" onclick={() => dialog.close()} aria-label="Close">✕</button>
		</header>

		<div class="body scroll">
			<div class="row3">
				<div class="stat"><span class="px">Lv</span><b>{p.level}</b></div>
				<div class="stat"><span class="px">AC</span><b>{species.ac}</b></div>
				<div class="stat"><span class="px">Prof</span><b>+{proficiencyBonus(p.level)}</b></div>
			</div>
			<HpBar current={p.hp.current} max={p.hp.max} />
			{#if p.level < 20}
				{@const lo = expNeeded(p.level)}
				{@const hi = expNeeded(p.level + 1)}
				<div class="xp">
					<span class="px">EXP</span>
					<div class="track"><div class="fill" style:width="{Math.min(100, Math.max(0, (p.exp - lo) / (hi - lo) * 100))}%"></div></div>
					<span class="px nums">{p.exp.toLocaleString()}/{hi.toLocaleString()}</span>
				</div>
			{/if}

			<div class="attrs">
				{#each ATTRIBUTES as a (a)}
					<div class="attr"><span class="px">{a}</span><b>{p.attributes[a]}</b><small>{sign(modifier(p.attributes[a]))}</small></div>
				{/each}
			</div>

			<dl class="facts">
				<dt class="px">Nature</dt><dd>{p.nature}</dd>
				<dt class="px">Ability</dt><dd title={ability?.description}>{ability?.name ?? p.abilityId}</dd>
				<dt class="px">Held</dt><dd>{p.heldItemId ? (game.data?.items.get(p.heldItemId)?.name ?? p.heldItemId) : "—"}</dd>
				<dt class="px">EXP</dt><dd>{p.exp.toLocaleString()}</dd>
			</dl>
			{#if ability}<p class="ability-text">{ability.description}</p>{/if}

			<h3 class="px">Moves</h3>
			<ul class="moves">
				{#each p.moves as km (km.moveId)}
					{@const move = game.data?.moves.get(km.moveId)}
					{#if move}
						{@const s = moveSummary(move, p)}
						<li style:--type={typeColor(move.type)}>
							<a href={Url.moves(move.id)} target="_blank" rel="noreferrer" class="mname">{move.name}</a>
							<span class="chip" style:background={typeColor(move.type)}>{move.type}</span>
							<span class="detail">
								{#if s.toHit != null}{sign(s.toHit)} hit{/if}
								{#if s.saveDc != null}DC {s.saveDc} {s.saveAttribute?.toUpperCase()}{/if}
								{#if s.damage} · {s.damage}{/if}
							</span>
							<span class="pp px">PP {s.ppLeft}/{move.pp}</span>
						</li>
					{/if}
				{/each}
			</ul>
		</div>

		<footer>
			{#if p.level < 20 && (canLevelUp(p) || game.isDm)}
				<button class="btn gold levelup" onclick={() => { leveling = true; dialog.close() }}>{canLevelUp(p) ? "Level up!" : "Level up (DM)"}</button>
			{/if}
			{#if inParty}
				<button class="btn" onclick={() => { game.move(p!.id, { area: "box", box: 0 }); dialog.close() }}>Send to PC</button>
			{:else}
				<button class="btn sky" onclick={() => { game.move(p!.id, { area: "party" }); dialog.close() }}>Add to party</button>
			{/if}
			<a class="btn ghost" href={Url.pokemon(species.id)} target="_blank" rel="noreferrer">Pokédex entry</a>
		</footer>
	{/if}
</dialog>

{#if leveling && p}<LevelUpDialog pokemon={p} onclose={() => { leveling = false; dialog.showModal() }} />{/if}

<style>
	.game-dialog {
		width: min(520px, calc(100vw - 24px));
		max-height: calc(100dvh - 24px);
		padding: 0;
		color: var(--g-text);
		background: var(--g-panel);
		border: 2px solid var(--g-edge);
		box-shadow: 0 0 0 2px var(--g-line), 0 12px 40px rgb(0 0 0 / 0.6);
		border-radius: 8px;
		display: flex;
		flex-direction: column;
	}
	.game-dialog:not([open]) { display: none; }
	.game-dialog::backdrop { background: rgb(5 6 12 / 0.7); }
	.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }

	header {
		display: flex;
		gap: 12px;
		align-items: center;
		padding: 12px;
		background: linear-gradient(135deg, color-mix(in srgb, var(--type) 40%, var(--g-panel-2)), var(--g-panel-2));
		border-bottom: 2px solid var(--g-edge);
	}
	.art { width: 96px; height: 96px; flex: none; background: radial-gradient(circle, rgb(255 255 255 / 0.18), transparent 70%); }
	.id { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
	.nick input { width: 100%; font-weight: 700; font-size: 18px; background: rgb(0 0 0 / 0.25); }
	.species { margin: 0; font-size: 8px; }
	.species a { color: var(--g-text); }
	.shiny { color: var(--g-gold); margin-left: 6px; }
	.types { margin: 0; }
	.close { align-self: flex-start; min-width: 40px; }

	.body { padding: 12px; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; }
	.row3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
	.stat, .attr { background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; padding: 6px; text-align: center; display: flex; flex-direction: column; gap: 2px; }
	.stat span, .attr span { font-size: 7px; color: var(--g-muted); text-transform: uppercase; }
	.stat b, .attr b { font-size: 18px; }
	.attr small { color: var(--g-mint); }
	.attrs { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }
	@media (max-width: 420px) { .attrs { grid-template-columns: repeat(3, 1fr); } }

	.facts { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin: 0; align-items: baseline; }
	.facts dt { font-size: 8px; color: var(--g-muted); text-transform: uppercase; }
	.facts dd { margin: 0; }
	.ability-text { margin: 0; color: var(--g-muted); font-size: 13px; }

	h3 { font-size: 9px; margin: 4px 0 0; color: var(--g-muted); text-transform: uppercase; }
	.moves { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.moves li {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 2px 8px;
		padding: 8px 10px;
		background: color-mix(in srgb, var(--type) 16%, var(--g-panel-2));
		border: 2px solid var(--g-edge);
		border-left: 6px solid var(--type);
		border-radius: 4px;
	}
	.mname { color: var(--g-text); font-weight: 700; text-decoration: none; }
	.detail { color: var(--g-muted); font-size: 13px; }
	.pp { font-size: 8px; color: var(--g-gold); align-self: center; }

	.xp { display: flex; align-items: center; gap: 6px; }
	.xp > span:first-child { font-size: 8px; color: var(--g-sky); }
	.xp .track { flex: 1; height: 6px; background: #0b0d14; border: 2px solid var(--g-edge); border-radius: 3px; overflow: hidden; }
	.xp .fill { height: 100%; background: var(--g-sky); }
	.xp .nums { font-size: 7px; color: var(--g-muted); }
	.levelup { animation: pulse 1s steps(2) infinite; }
	@keyframes pulse { 50% { filter: brightness(1.3); } }
	@media (prefers-reduced-motion: reduce) { .levelup { animation: none; } }
	footer { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px; border-top: 2px solid var(--g-edge); }
	footer .btn { flex: 1; text-align: center; text-decoration: none; display: grid; place-items: center; }
</style>
