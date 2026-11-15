<script lang="ts">
	import { game } from "../store.svelte"
	import { spriteOf } from "../gameData"
	import { moveSummary } from "../rules"
	import HpBar from "./HpBar.svelte"
	import { typeColor } from "./types"

	type Menu = "main" | "fight" | "bag" | "pokemon"
	let menu = $state<Menu>("main")
	/** A move or ball waiting for the player's real-dice result. */
	let pending = $state<{ kind: "move", moveId: string } | { kind: "ball", itemId: string } | { kind: "hurt" } | null>(null)
	let rollValue = $state<number | null>(null)

	let enc = $derived(game.encounter!)
	let enemy = $derived(game.enemy!)
	let enemySide = $derived(enc.enemies[enc.activeEnemy])
	let enemySpecies = $derived(game.species(enemy.speciesId))
	let me = $derived(game.activePokemon)
	let mySpecies = $derived(me ? game.species(me.speciesId) : undefined)
	let over = $derived(enc.outcome !== "ongoing")
	let balls = $derived((game.trainer?.inventory ?? []).filter((i) => game.data?.items.get(i.itemId)?.type === "pokeball"))
	let lastLines = $derived(enc.log.slice(-3))

	const confirm = () => {
		if (!pending || rollValue == null || Number.isNaN(rollValue)) return
		if (pending.kind === "move") game.useMove(pending.moveId, Math.max(0, rollValue))
		else if (pending.kind === "ball") game.throwBall(pending.itemId, rollValue)
		else game.takeDamage(Math.max(0, rollValue))
		pending = null
		rollValue = null
		menu = "main"
	}
</script>

<section class="stage" aria-label="Encounter">
	<div class="field" data-biome={enc.biome ?? "field"}>
		<!-- Enemy -->
		<div class="hud enemy-hud">
			<div class="hud-top">
				<span class="hud-name">{game.pokemonName(enemy)}{#if enemy.shiny} <span class="shiny">★</span>{/if}</span>
				<span class="px lv">{enemySide.revealed.level ? `Lv${enemy.level}` : "Lv?"}</span>
			</div>
			<HpBar current={enemy.hp.current} max={enemy.hp.max} hidden={!enemySide.revealed.hp} showNumbers={false} />
		</div>
		<div class="mon enemy-mon" class:fainted={enemy.hp.current === 0} class:caught={enc.outcome === "caught"}>
			<span class="platform"></span>
			<img class="sprite" src={spriteOf(enemySpecies, enemy.shiny)} alt={enemySpecies?.name} width="96" height="96" />
		</div>

		<!-- Player -->
		<div class="mon my-mon" class:fainted={me?.hp.current === 0}>
			<span class="platform"></span>
			{#if me}<img class="sprite" src={spriteOf(mySpecies, me.shiny)} alt={mySpecies?.name} width="96" height="96" />{/if}
		</div>
		<div class="hud my-hud">
			{#if me}
				<div class="hud-top">
					<span class="hud-name">{game.pokemonName(me)}</span>
					<span class="px lv">Lv{me.level}</span>
				</div>
				<HpBar current={me.hp.current} max={me.hp.max} />
			{:else}
				<p class="px none">No Pokémon out</p>
			{/if}
		</div>
	</div>

	<div class="console">
		<div class="log" aria-live="polite">
			{#each lastLines as line, i (enc.log.length - lastLines.length + i)}<p>{line}</p>{/each}
		</div>

		<div class="commands">
			{#if pending}
				<form class="roll" onsubmit={(e) => { e.preventDefault(); confirm() }}>
					<label>
						<span class="px">
							{#if pending.kind === "move"}Damage dealt (0 = miss){:else if pending.kind === "ball"}Your capture roll (DC {game.catchDcFor()}){:else}Damage taken{/if}
						</span>
						<!-- svelte-ignore a11y_autofocus -->
						<input type="number" inputmode="numeric" min="0" bind:value={rollValue} autofocus required />
					</label>
					<div class="pair">
						<button type="button" class="btn ghost" onclick={() => { pending = null; rollValue = null }}>Back</button>
						<button type="submit" class="btn mint">OK</button>
					</div>
				</form>
			{:else if over}
				<div class="grid2">
					<button class="btn sky wide" onclick={() => game.run()}>Continue</button>
				</div>
			{:else if menu === "main"}
				<div class="grid2">
					<button class="btn red" disabled={!me || me.hp.current === 0} onclick={() => menu = "fight"}>Fight</button>
					<button class="btn gold" onclick={() => menu = "bag"}>Bag</button>
					<button class="btn mint" onclick={() => menu = "pokemon"}>Pokémon</button>
					<button class="btn sky" onclick={() => game.run()}>Run</button>
				</div>
				<button class="hurt" onclick={() => pending = { kind: "hurt" }}>DM: {me ? game.pokemonName(me) : "your Pokémon"} takes damage…</button>
			{:else if menu === "fight" && me}
				<div class="grid2">
					{#each me.moves as km (km.moveId)}
						{@const move = game.data?.moves.get(km.moveId)}
						{#if move}
							{@const s = moveSummary(move, me)}
							<button class="btn move" style:--type={typeColor(move.type)} disabled={s.ppLeft <= 0} onclick={() => pending = { kind: "move", moveId: move.id }}>
								<span class="mv-name">{move.name}</span>
								<span class="mv-meta">
									{#if s.toHit != null}+{s.toHit} hit{:else if s.saveDc != null}DC{s.saveDc}{/if}{#if s.damage} · {s.damage}{/if}
								</span>
								<span class="mv-pp">PP {s.ppLeft}/{move.pp}</span>
							</button>
						{/if}
					{/each}
				</div>
				<button class="back" onclick={() => menu = "main"}>◀ Back</button>
			{:else if menu === "bag"}
				<div class="grid2">
					{#each balls as b (b.itemId)}
						<button class="btn" disabled={enc.kind !== "wild"} onclick={() => pending = { kind: "ball", itemId: b.itemId }}>
							{game.data?.items.get(b.itemId)?.name} ×{b.quantity}
						</button>
					{:else}
						<p class="px none">No Poké Balls</p>
					{/each}
				</div>
				<button class="back" onclick={() => menu = "main"}>◀ Back</button>
			{:else if menu === "pokemon"}
				<div class="grid2">
					{#each game.party as p (p.id)}
						<button class="btn" disabled={p.hp.current === 0 || p.id === me?.id} onclick={() => { game.switchTo(p.id); menu = "main" }}>
							{game.pokemonName(p)} <small>{p.hp.current}/{p.hp.max}</small>
						</button>
					{/each}
				</div>
				<button class="back" onclick={() => menu = "main"}>◀ Back</button>
			{/if}
		</div>
	</div>
</section>

<style>
	.stage { display: flex; flex-direction: column; min-height: 0; height: 100%; }

	.field {
		position: relative;
		flex: 1;
		min-height: 260px;
		overflow: hidden;
		border: 2px solid var(--g-edge);
		border-radius: 6px 6px 0 0;
		background:
			linear-gradient(180deg, #7fc6ff 0%, #bfe6ff 42%, #9ed67a 42%, #6fb552 100%);
	}
	.field[data-biome="cave"], .field[data-biome="ruin"] { background: linear-gradient(180deg, #2c2a3a 0%, #45405a 42%, #5a5168 42%, #3a3446 100%); }
	.field[data-biome="ocean"], .field[data-biome="beach"], .field[data-biome="lake"], .field[data-biome="pond"], .field[data-biome="river"], .field[data-biome="riverside"], .field[data-biome="reef"] { background: linear-gradient(180deg, #8fd3ff 0%, #c9ecff 40%, #3c8fd6 40%, #2a6fb0 100%); }
	.field[data-biome="desert"], .field[data-biome="badland"] { background: linear-gradient(180deg, #ffd38a 0%, #ffe9bf 42%, #e2b56a 42%, #c99349 100%); }
	.field[data-biome="volcano"] { background: linear-gradient(180deg, #4a1f1f 0%, #8a3a2a 42%, #5a2d24 42%, #3a1c18 100%); }
	.field[data-biome="glacier"], .field[data-biome="tundra"], .field[data-biome="polar-sea"] { background: linear-gradient(180deg, #cfe9ff 0%, #f2fbff 42%, #dfeef8 42%, #b9d6ea 100%); }
	.field[data-biome="city"], .field[data-biome="industrial"] { background: linear-gradient(180deg, #9fb0c8 0%, #d3dbe6 42%, #8a929e 42%, #6c737e 100%); }

	.mon { position: absolute; width: 34%; max-width: 220px; aspect-ratio: 1; display: grid; place-items: end center; }
	.mon img { width: 100%; height: auto; position: relative; z-index: 1; }
	.platform { position: absolute; bottom: 4%; left: 6%; right: 6%; height: 18%; border-radius: 50%; background: rgb(0 0 0 / 0.18); box-shadow: inset 0 -6px 0 rgb(0 0 0 / 0.12); }
	.enemy-mon { right: 6%; top: 10%; animation: slide-in-right 500ms steps(10) both; }
	.my-mon { left: 6%; bottom: -4%; animation: slide-in-left 500ms steps(10) both; }
	.my-mon img { transform: scaleX(-1); }
	.fainted img { animation: faint 600ms steps(8) forwards; }
	.caught img { animation: caught 700ms steps(8) forwards; }

	.hud {
		position: absolute;
		width: min(46%, 300px);
		padding: 8px 10px;
		background: rgb(20 24 38 / 0.92);
		border: 2px solid var(--g-edge);
		box-shadow: 0 0 0 2px var(--g-line);
		border-radius: 6px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		z-index: 2;
	}
	.enemy-hud { left: 4%; top: 6%; }
	.my-hud { right: 4%; bottom: 8%; }
	.hud-top { display: flex; justify-content: space-between; gap: 6px; align-items: baseline; }
	.hud-name { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.lv { font-size: 9px; color: var(--g-gold); }
	.shiny { color: var(--g-gold); }
	.none { font-size: 9px; color: var(--g-muted); margin: 0; }

	.console {
		display: grid;
		grid-template-columns: 1fr minmax(240px, 46%);
		gap: 10px;
		padding: 10px;
		background: var(--g-panel);
		border: 2px solid var(--g-edge);
		border-top: 0;
		border-radius: 0 0 6px 6px;
	}
	@media (max-width: 640px) { .console { grid-template-columns: 1fr; } }
	.log {
		background: #f4f1e8;
		color: #22222a;
		border: 3px solid #3a3f55;
		border-radius: 6px;
		padding: 8px 12px;
		min-height: 96px;
		font-size: 15px;
		box-shadow: inset 0 0 0 2px #c9c3b0;
	}
	.log p { margin: 0 0 2px; }
	.commands { display: flex; flex-direction: column; gap: 6px; }
	.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
	.wide { grid-column: 1 / -1; }
	.move {
		background: color-mix(in srgb, var(--type) 70%, #111);
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 3px;
		text-align: left;
		text-transform: none;
	}
	.mv-name { font-size: 9px; }
	.mv-meta { font-family: var(--g-ui); font-size: 12px; opacity: 0.9; }
	.mv-pp { font-size: 7px; color: var(--g-gold); }
	.back, .hurt { all: unset; cursor: pointer; font-family: var(--g-pixel); font-size: 8px; color: var(--g-muted); padding: 6px 2px; }
	.back:hover, .hurt:hover { color: var(--g-text); }
	.roll { display: flex; flex-direction: column; gap: 8px; }
	.roll label { display: flex; flex-direction: column; gap: 6px; }
	.roll label span { font-size: 8px; color: var(--g-muted); }
	.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }

	@keyframes slide-in-right { from { transform: translateX(120%); } }
	@keyframes slide-in-left { from { transform: translateX(-120%); } }
	@keyframes faint { to { transform: translateY(60%); opacity: 0; } }
	@keyframes caught { 50% { transform: scale(0.4); filter: brightness(3); } to { transform: scale(0); opacity: 0; } }
	@media (prefers-reduced-motion: reduce) { .mon, .mon img { animation: none !important; } }
</style>
