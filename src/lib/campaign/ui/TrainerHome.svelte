<script lang="ts">
	import { game } from "../store.svelte"
	import { battle } from "../battle.svelte"
	import { spriteOf } from "../gameData"
	import DmTools from "./DmTools.svelte"
	import TrainerSheet from "./TrainerSheet.svelte"
	import TrainerLevelUpDialog from "./TrainerLevelUpDialog.svelte"
	import { trainerIcon } from "../trainerSheet"
	import ExplorePanel from "./ExplorePanel.svelte"
	import { explore } from "../explore.svelte"

	import type { TrainerProgress } from "../repo"

	let editingName = $state(false)
	let name = $state("")

	let lead = $derived(game.party[0])
	let leadSpecies = $derived(lead ? game.species(lead.speciesId) : undefined)
	/** other players' live battles this player can watch */
	let watchable = $derived(battle.live.filter((e) => !game.trainer || !e.participants.includes(game.trainer.id)))
	let recent = $derived([...game.log].reverse().slice(0, 8))

	// Trainer level progress, re-read whenever the trainer's data changes (levels, Pokédex, Pokémon levels).
	let progress = $state<TrainerProgress | null>(null)
	let levelMsg = $state<string | null>(null)
	let sheetOpen = $state(false)
	let levelingTrainer = $state(false)
	$effect(() => {
		void game.trainer
		const check = () => game.trainerProgress().then((p) => progress = p)
		void check()
		// The DM can unlock milestone level-ups at any time: re-check now and then and when the tab comes back.
		const timer = setInterval(check, 15000)
		window.addEventListener("focus", check)
		return () => { clearInterval(timer); window.removeEventListener("focus", check) }
	})
	const methodLabel = { "pokemon-levels": "Pokémon levels", pokedex: "Pokédex entries", milestone: "Milestones" }
</script>

<section class="home">
	<div class="card panel">
		<div class="avatar">
			{#if trainerIcon(game.trainerRow?.sheet)}<img class="sprite" src={trainerIcon(game.trainerRow?.sheet)} alt="" width="96" height="96" />{:else if lead}<img class="sprite" src={spriteOf(leadSpecies, lead.shiny)} alt="" width="96" height="96" />{/if}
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
			<button class="btn sky small sheetbtn" class:ready={progress?.ready} onclick={() => sheetOpen = true}>📋 Trainer sheet{progress?.ready ? " ★" : ""}</button>
			{#if progress && progress.level < 20}
				<div class="tl">
					{#if progress.method === "milestone"}
						<span class="px meta">{progress.unlocked ? (progress.ready ? `Milestone reached! Level up to Lv ${progress.level + 1}` : `Unlocked up to Lv ${progress.target}`) : "Levels at milestones (DM)"}</span>
					{:else}
						<span class="px meta">{methodLabel[progress.method]} {progress.current}/{progress.target} → Lv {progress.level + 1}</span>
						<div class="track"><div class="fill" style:width="{Math.min(100, (progress.current ?? 0) / (progress.target ?? 1) * 100)}%"></div></div>
					{/if}
					{#if progress.ready}<span class="px meta readyhint">★ Ready! Open your trainer sheet to level up.</span>{/if}
				</div>
			{/if}
			{#if levelMsg}<p class="lvmsg">{levelMsg}</p>{/if}
		</div>
	</div>

	{#if game.isDm}
	<DmTools />
	<div class="panel explore">
		<h2 class="panel-title">Encounters</h2>
		<p class="hint waiting">Build wild encounters and trainer battles, launch them to players and run the battle from <b>Console → Encounters</b>.</p>
		{#if explore.list.some((x) => x.status === "active")}
			<ul class="watch">
				{#each explore.list.filter((x) => x.status === "active") as x (x.id)}
					<li><span>🧭 <b>{x.log[0]?.replace(" set off exploring.", "")}</b> exploring <small class="px">{x.members.length} trainer{x.members.length > 1 ? "s" : ""} · step {x.step}{x.event ? ` · ${x.event.title}` : ""}</small></span>
						{#if x.encounter_id && battle.live.some((b) => b.id === x.encounter_id)}<button class="btn sky sm" onclick={() => battle.open(x.encounter_id)}>👁 Watch</button>{/if}</li>
				{/each}
			</ul>
		{/if}
	</div>
	{:else}
	<ExplorePanel />
	{#if watchable.length}
	<div class="panel explore">
		<h2 class="panel-title">Battles to watch</h2>
			<ul class="watch">
				{#each watchable as w (w.id)}
					<li><span><b>{w.title}</b>{#if w.round > 0} <small class="px">Round {w.round}</small>{/if}</span><button class="btn sky sm" onclick={() => battle.open(w.id)}>👁 Watch</button></li>
				{/each}
			</ul>
	</div>
	{/if}
	{/if}

	<div class="panel journal">
		<h2 class="panel-title">Journal</h2>
		<ul class="scroll">
			{#each recent as line, i (i)}<li>{line}</li>{:else}<li class="muted">Nothing yet. Your adventure starts here.</li>{/each}
		</ul>
	</div>
</section>

{#if sheetOpen}<TrainerSheet onclose={() => sheetOpen = false}
	levelUp={progress && progress.level < 20 && (progress.ready || game.isDm) ? { label: progress.ready ? "Level up!" : "Level up (DM)", open: () => levelingTrainer = true } : null} />{/if}
{#if levelingTrainer}<TrainerLevelUpDialog onclose={() => levelingTrainer = false} ondone={async (m) => { levelMsg = m; progress = await game.trainerProgress() }} />{/if}

<style>
	.home { display: flex; flex-direction: column; gap: 14px; min-height: 0; height: 100%; }
	.card { display: flex; gap: 14px; align-items: center; padding: 14px; background: linear-gradient(135deg, #2b2246, var(--g-panel) 60%); }
	.avatar { width: 96px; height: 96px; flex: none; border-radius: 50%; background: radial-gradient(circle, rgb(255 255 255 / 0.15), transparent 70%); border: 2px solid var(--g-line); display: grid; place-items: center; overflow: hidden; }
	.who { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
	.name { all: unset; cursor: text; font-size: 22px; font-weight: 800; }
	.name:hover { text-decoration: underline dotted; }
	.meta { margin: 0; font-size: 8px; color: var(--g-muted); }
	.tl { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 4px; }
	.tl .track { flex: 1; min-width: 80px; height: 6px; background: #0b0d14; border: 2px solid var(--g-edge); border-radius: 3px; overflow: hidden; }
	.tl .fill { height: 100%; background: var(--g-gold); }
	.small { min-height: 32px; padding: 6px 10px; font-size: 8px; }
	.sheetbtn.ready { animation: pulse 1s steps(2) infinite; }
	.readyhint { color: var(--g-gold); }
	@keyframes pulse { 50% { filter: brightness(1.3); } }
	@media (prefers-reduced-motion: reduce) { .sheetbtn.ready { animation: none; } }
	.sheetbtn { align-self: flex-start; margin-top: 4px; }
	.lvmsg { margin: 4px 0 0; font-size: 13px; color: var(--g-gold); }

	.watch { list-style: none; margin: 10px 12px; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.watch li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 4px; }
	.watch small { color: var(--g-gold); font-size: 8px; }
	.explore .hint { margin: 10px 12px 0; color: var(--g-muted); font-size: 13px; }

	.waiting { padding-bottom: 14px; }
	.journal { flex: 1; min-height: 120px; display: flex; flex-direction: column; }
	.journal ul { list-style: none; margin: 0; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
	.muted { color: var(--g-muted); }
</style>
