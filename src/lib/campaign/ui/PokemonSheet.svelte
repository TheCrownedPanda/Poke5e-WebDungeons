<script lang="ts">
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import { ATTRIBUTES, modifier, moveSummary, movesAvailableAtLevel, proficiencyBonus } from "../rules"
	import type { OwnedPokemon } from "../types"
	import HpBar from "./HpBar.svelte"
	import { typeColor } from "./types"
	import { popup } from "../popup.svelte"
	import { canLevelUp, expNeeded } from "../levelup"
	import LevelUpDialog from "./LevelUpDialog.svelte"
	import { campaignDb as db, friendlyError } from "../supabase"

	let { pokemonId, onclose }: { pokemonId: string, onclose: () => void } = $props()

	let dialog: HTMLDialogElement
	let p = $derived<OwnedPokemon | undefined>(game.trainer?.pokemon[pokemonId])
	let species = $derived(p ? game.species(p.speciesId) : undefined)
	let ability = $derived(p ? game.data?.abilities.get(p.abilityId) : undefined)
	let inParty = $derived(game.trainer?.party.includes(pokemonId) ?? false)
	let leveling = $state(false)
	/** the DM's milestone switch can also unlock Pokémon level-ups (up to a level the DM sets) */
	let milestoneCap = $state<number | null>(null)
	$effect(() => { void game.pokemonMilestoneCap().then((c) => milestoneCap = c) })
	const milestoneReady = (lv: number) => milestoneCap != null && lv + 1 <= milestoneCap
	// DM: take this Pokémon away from its player (stolen / confiscated) — see HeldPokemon.svelte
	let taking = $state(false)
	let holder = $state("")
	let takeNote = $state("")
	let takeError = $state<string | null>(null)
	let npcs = $derived(game.trainers.filter((t) => !t.owner_id))
	let playersMon = $derived(game.isDm && !!game.trainerRow?.owner_id)
	const takeAway = async () => {
		const { error } = await db.rpc("hold_pokemon", { _pokemon: pokemonId, _holder: holder || null, _note: takeNote })
		if (error) { takeError = friendlyError(error); return }
		game.notify(`${p ? game.pokemonName(p) : "The Pokémon"} was taken away${holder ? ` by ${npcs.find((n) => n.id === holder)?.name}` : ""}.`)
		window.dispatchEvent(new Event("held-pokemon-changed"))
		taking = false
		dialog.close()
		await game.refresh()
	}
	let editingMoves = $state(false)
	let draftMoves = $state<string[]>([])
	let movesError = $state<string | null>(null)
	let moveOptions = $derived(p && species ? [...new Set([...p.moves.map((m) => m.moveId), ...movesAvailableAtLevel(species, p.level)])]
		.sort((a, b) => (game.data?.moves.get(a)?.name ?? a).localeCompare(game.data?.moves.get(b)?.name ?? b)) : [])
	const startEditMoves = () => {
		draftMoves = [0, 1, 2, 3].map((i) => p?.moves[i]?.moveId ?? "")
		movesError = null
		editingMoves = true
	}
	const saveMoves = async () => {
		const ids = draftMoves.filter(Boolean)
		if (new Set(ids).size !== ids.length) return movesError = "Each move only once."
		if (!ids.length) return movesError = "Pick at least one move."
		movesError = await game.setMoves(p!, ids)
		if (!movesError) editingMoves = false
	}
	let nickname = $derived(p?.nickname ?? "")
	/** the name is plain text until Edit is pressed (an input here grabbed focus and popped up phone keyboards) */
	let renaming = $state(false)

	$effect(() => {
		dialog?.showModal()
	})

	const saveNickname = () => {
		if (p && (nickname.trim() || null) !== p.nickname) game.updatePokemon({ ...p, nickname: nickname.trim() || null }, `Renamed ${species?.name} to ${nickname.trim() || species?.name}.`)
		renaming = false
	}
	const cancelRename = () => { nickname = p?.nickname ?? ""; renaming = false }
	const sign = (n: number) => n >= 0 ? `+${n}` : `${n}`
</script>

<dialog bind:this={dialog} class="sheet game-dialog" onclose={() => { if (!leveling) onclose() }} aria-label="Pokémon summary">
	{#if p && species}
		<header style:--type={typeColor(species.type[0])}>
			<div class="art">
				<img class="sprite" src={spriteOf(species, p.shiny)} alt={species.name} width="96" height="96" />
			</div>
			<div class="id">
				{#if renaming}
					<form class="nick" onsubmit={(e) => { e.preventDefault(); saveNickname() }}>
						<label><span class="sr-only">Nickname</span>
							<!-- svelte-ignore a11y_autofocus -->
							<input bind:value={nickname} placeholder={species.name} maxlength="24" autofocus onkeydown={(e) => e.key === "Escape" && (e.preventDefault(), cancelRename())} />
						</label>
						<button class="btn mint xs">Save</button>
						<button type="button" class="btn ghost xs" onclick={cancelRename}>Cancel</button>
					</form>
				{:else}
					<div class="nick">
						<h2 class="name">{p.nickname || species.name}</h2>
						<button class="btn ghost xs" onclick={() => renaming = true} aria-label="Edit name">✎ Edit</button>
					</div>
				{/if}
				<p class="species px">
					<button class="linkish" onclick={() => popup.open({ kind: "species", id: species!.id })}>#{String(species.number).padStart(3, "0")} {species.name}</button>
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
				<dt class="px">Ability</dt><dd><button class="linkish" onclick={() => popup.open({ kind: "ability", id: p!.abilityId })}>{ability?.name ?? p.abilityId}</button></dd>
				<dt class="px">Held</dt><dd>{p.heldItemId ? (game.data?.items.get(p.heldItemId)?.name ?? p.heldItemId) : "—"}</dd>
				<dt class="px">EXP</dt><dd>{p.exp.toLocaleString()}</dd>
			</dl>
			{#if ability}<p class="ability-text">{ability.description}</p>{/if}

			<h3 class="px movesh">Moves {#if !editingMoves}<button class="btn ghost tiny" onclick={startEditMoves}>Change moves</button>{/if}</h3>
			{#if editingMoves}
				<div class="moveedit">
					<p class="hint">Any move {species.name} learns at level {p.level} or lower, or one it already knows. Tap a name to read it.</p>
					{#each [0, 1, 2, 3] as i (i)}
						<div class="slot">
							<select bind:value={draftMoves[i]} aria-label="Move {i + 1}">
								<option value="">— empty —</option>
								{#each moveOptions as id (id)}<option value={id}>{game.data?.moves.get(id)?.name ?? id} ({game.data?.moves.get(id)?.type})</option>{/each}
							</select>
							{#if draftMoves[i]}<button class="btn ghost tiny" onclick={() => popup.open({ kind: "move", id: draftMoves[i] })} aria-label="Read move">?</button>{/if}
						</div>
					{/each}
					{#if movesError}<p class="merr">{movesError}</p>{/if}
					<div class="slot"><button class="btn ghost" onclick={() => editingMoves = false}>Cancel</button><button class="btn mint" onclick={saveMoves}>Save moves</button></div>
				</div>
			{/if}
			<ul class="moves">
				{#each p.moves as km (km.moveId)}
					{@const move = game.data?.moves.get(km.moveId)}
					{#if move}
						{@const s = moveSummary(move, p)}
						<li style:--type={typeColor(move.type)}>
							<button class="mname linkish" onclick={() => popup.open({ kind: "move", id: move.id })}>{move.name}</button>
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
			{#if p.level < 20 && (canLevelUp(p) || milestoneReady(p.level) || game.isDm)}
				<button class="btn gold levelup" onclick={() => { leveling = true; dialog.close() }}>{canLevelUp(p) || milestoneReady(p.level) ? "Level up!" : "Level up (DM)"}</button>
			{/if}
			{#if inParty}
				<button class="btn" onclick={() => { game.move(p!.id, { area: "box", box: 0 }); dialog.close() }}>Send to PC</button>
			{:else}
				<button class="btn sky" onclick={() => { game.move(p!.id, { area: "party" }); dialog.close() }}>Add to party</button>
			{/if}
			<button class="btn ghost" onclick={() => popup.open({ kind: "species", id: species!.id })}>Pokédex entry</button>
			{#if playersMon}<button class="btn ghost" onclick={() => { taking = !taking; takeError = null }}>🔒 Take away</button>{/if}
		</footer>
		{#if taking}
			<form class="take" onsubmit={(e) => { e.preventDefault(); takeAway() }}>
				<p><b>Take {game.pokemonName(p)} from {game.trainer?.name}?</b> It leaves their party / PC and they can't see it until you give it back (Console → Campaign → Held Pokémon). It remembers its original trainer.</p>
				<label>Who has it now?
					<select bind:value={holder}>
						<option value="">Nobody (locked away)</option>
						{#each npcs as n (n.id)}<option value={n.id}>{n.name}</option>{/each}
					</select>
				</label>
				<label>Note (optional) <input bind:value={takeNote} maxlength="120" placeholder="Stolen by Team Rocket in Cerulean" /></label>
				{#if takeError}<p class="err">{takeError}</p>{/if}
				<div class="pair"><button type="button" class="btn ghost" onclick={() => taking = false}>Cancel</button><button class="btn red">🔒 Take it</button></div>
			</form>
		{/if}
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
	.nick { display: flex; align-items: center; gap: 6px; min-width: 0; }
	.nick label { flex: 1; min-width: 0; }
	.nick input { width: 100%; font-weight: 700; font-size: 18px; background: rgb(0 0 0 / 0.25); }
	.nick .name { margin: 0; font-size: 20px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.xs { min-height: 30px; padding: 2px 8px; font-size: 7px; flex: none; }
	.species { margin: 0; font-size: 8px; }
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
	.movesh { display: flex; justify-content: space-between; align-items: center; }
	.tiny { min-height: 28px; padding: 4px 8px; font-size: 7px; }
	.moveedit { display: flex; flex-direction: column; gap: 6px; padding: 8px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.moveedit .hint { margin: 0; color: var(--g-muted); font-size: 13px; }
	.slot { display: flex; gap: 6px; }
	.slot select { flex: 1; min-width: 0; }
	.slot .btn { flex: 1; }
	.slot .tiny { flex: 0 0 auto; }
	.merr { margin: 0; padding: 6px 8px; background: var(--g-red-dark); border-radius: 4px; }
	.linkish { all: unset; cursor: pointer; color: inherit; text-decoration: underline dotted; }
	.linkish:focus-visible { outline: 2px solid var(--g-gold); }
	footer { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px; border-top: 2px solid var(--g-edge); }
	.take { display: flex; flex-direction: column; gap: 8px; padding: 0 12px 12px; font-size: 14px; }
	.take label { display: flex; flex-direction: column; gap: 4px; }
	.take .err { color: var(--g-red); margin: 0; }
	.take .pair { display: flex; gap: 8px; justify-content: flex-end; }
	footer .btn { flex: 1; text-align: center; text-decoration: none; display: grid; place-items: center; }
</style>
