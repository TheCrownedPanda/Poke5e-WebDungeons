<script lang="ts">
	import "@fontsource/press-start-2p/400.css"
	import "$lib/campaign/ui/theme.css"
	import { onMount } from "svelte"
	import { game } from "$lib/campaign/store.svelte"
	import PartyPanel from "$lib/campaign/ui/PartyPanel.svelte"
	import PcPanel from "$lib/campaign/ui/PcPanel.svelte"
	import BagPanel from "$lib/campaign/ui/BagPanel.svelte"
	import DexPanel from "$lib/campaign/ui/DexPanel.svelte"
	import PokemonSheet from "$lib/campaign/ui/PokemonSheet.svelte"
	import EncounterStage from "$lib/campaign/ui/EncounterStage.svelte"
	import TrainerHome from "$lib/campaign/ui/TrainerHome.svelte"
	import type { OwnedPokemon } from "$lib/campaign/types"
	import { Url } from "$lib/site/url"

	type SideTab = "pc" | "bag" | "dex"
	type MobileView = "party" | "stage" | "side"

	let sideTab = $state<SideTab>("pc")
	let mobileView = $state<MobileView>("stage")
	let selected = $state<string | null>(null)
	let menuOpen = $state(false)

	onMount(() => { game.init() })

	const select = (p: OwnedPokemon) => selected = p.id
	const sideTabs: { id: SideTab, label: string }[] = [
		{ id: "pc", label: "PC" },
		{ id: "bag", label: "Bag" },
		{ id: "dex", label: "Dex" },
	]
</script>

<svelte:head>
	<title>Table Companion</title>
	<meta name="theme-color" content="#10121b" />
</svelte:head>

<div class="game">
	<header class="topbar">
		<div class="brand">
			<span class="logo" aria-hidden="true"></span>
			<span class="px title">Table Companion</span>
		</div>
		<div class="status px">
			{#if game.trainer}
				<span class="pill">{game.trainer.name}</span>
				<span class="pill gold">₽{game.trainer.money.toLocaleString()}</span>
			{/if}
		</div>
		<div class="menu-wrap">
			<button class="btn ghost" aria-expanded={menuOpen} aria-controls="game-menu" onclick={() => menuOpen = !menuOpen}>Menu</button>
			{#if menuOpen}
				<nav id="game-menu" class="menu panel">
					<a href={Url.pokemon()}>Pokédex reference</a>
					<a href={Url.moves()}>Moves</a>
					<a href={Url.items()}>Items</a>
					<a href={Url.rules.all()}>Rules</a>
					<a href={Url.credits()}>Credits</a>
				</nav>
			{/if}
		</div>
	</header>

	{#if game.error}
		<p class="fatal panel">Couldn't load game data: {game.error}</p>
	{:else if !game.trainer}
		<p class="loading px">Loading…</p>
	{:else}
		<main class="board" data-mobile={mobileView}>
			<div class="col party-col"><PartyPanel onselect={select} /></div>

			<div class="col stage-col">
				{#if game.encounter}<EncounterStage />{:else}<TrainerHome />{/if}
			</div>

			<div class="col side-col panel">
				<div class="tabs" role="tablist">
					{#each sideTabs as t (t.id)}
						<button role="tab" class="tab px" aria-selected={sideTab === t.id} onclick={() => sideTab = t.id}>{t.label}</button>
					{/each}
				</div>
				{#if sideTab === "pc"}<PcPanel onselect={select} />{:else if sideTab === "bag"}<BagPanel />{:else}<DexPanel />{/if}
			</div>
		</main>

		<nav class="mobile-nav" aria-label="Screens">
			<button class:on={mobileView === "party"} onclick={() => mobileView = "party"}><span class="ico">◓</span><span class="px">Party</span></button>
			<button class:on={mobileView === "stage"} onclick={() => mobileView = "stage"}><span class="ico">{game.encounter ? "⚔" : "⌂"}</span><span class="px">{game.encounter ? "Battle" : "Home"}</span></button>
			<button class:on={mobileView === "side"} onclick={() => mobileView = "side"}><span class="ico">▦</span><span class="px">PC · Bag</span></button>
		</nav>
	{/if}

	{#if selected}
		<PokemonSheet pokemonId={selected} onclose={() => selected = null} />
	{/if}

	{#if game.toast}
		<div class="toast px" role="status">{game.toast}</div>
	{/if}
</div>

<style>
	.topbar {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 16px;
		background: linear-gradient(180deg, #232842, #181c2c);
		border-bottom: 2px solid var(--g-edge);
		box-shadow: 0 2px 0 var(--g-line);
		z-index: 5;
	}
	.brand { display: flex; align-items: center; gap: 10px; }
	.logo {
		width: 22px; height: 22px; border-radius: 50%;
		background: linear-gradient(var(--g-red) 0 44%, var(--g-edge) 44% 56%, #f2f2f2 56%);
		border: 2px solid var(--g-edge);
		box-shadow: inset 0 0 0 4px transparent;
		position: relative;
	}
	.logo::after { content: ""; position: absolute; inset: 6px; border-radius: 50%; background: #f2f2f2; border: 2px solid var(--g-edge); }
	.title { font-size: 11px; }
	.status { flex: 1; display: flex; justify-content: flex-end; gap: 8px; font-size: 9px; }
	.pill { padding: 6px 10px; background: var(--g-panel-2); border: 2px solid var(--g-edge); border-radius: 999px; }
	.pill.gold { color: var(--g-gold); }
	.menu-wrap { position: relative; }
	.menu { position: absolute; right: 0; top: calc(100% + 8px); display: flex; flex-direction: column; min-width: 200px; padding: 6px; z-index: 20; }
	.menu a { padding: 10px; color: var(--g-text); text-decoration: none; border-radius: 4px; }
	.menu a:hover { background: var(--g-panel-3); }

	.board {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(250px, 300px) 1fr minmax(280px, 360px);
		gap: 16px;
		padding: 16px;
		max-width: 1500px;
		width: 100%;
		margin: 0 auto;
	}
	.col { min-height: 0; display: flex; flex-direction: column; }
	.party-col > :global(*) { flex: 1; }
	.stage-col { overflow-y: auto; }
	.side-col { overflow: hidden; }
	.tabs { display: flex; border-bottom: 2px solid var(--g-edge); }
	.tab {
		all: unset;
		flex: 1;
		text-align: center;
		padding: 12px 6px 10px;
		font-size: 11px !important;
		cursor: pointer;
		color: var(--g-muted);
		border-bottom: 3px solid transparent;
	}
	.tab[aria-selected="true"] { color: var(--g-text); border-bottom-color: var(--g-red); background: var(--g-panel-2); }
	.tab:focus-visible { outline: 2px solid var(--g-gold); outline-offset: -2px; }

	.mobile-nav { display: none; }

	.loading, .fatal { margin: auto; padding: 20px; }
	.loading { font-size: 11px; color: var(--g-muted); animation: blink 1s steps(2) infinite; }

	.toast {
		position: fixed;
		left: 50%;
		bottom: 90px;
		transform: translateX(-50%);
		padding: 12px 16px;
		background: #f4f1e8;
		color: #22222a;
		border: 3px solid #3a3f55;
		border-radius: 6px;
		font-size: 9px;
		z-index: 50;
		max-width: calc(100vw - 32px);
	}

	@keyframes blink { 50% { opacity: 0.3; } }

	@media (max-width: 1100px) {
		.board { grid-template-columns: minmax(230px, 270px) 1fr; }
		.side-col { grid-column: 1 / -1; min-height: 360px; }
		.board { overflow-y: auto; }
	}

	@media (max-width: 760px) {
		.topbar { padding: 8px 12px; }
		.title { display: none; }
		.board { display: flex; flex-direction: column; padding: 12px 16px; overflow: hidden; }
		.board > .col { display: none; flex: 1; }
		.board[data-mobile="party"] > .party-col,
		.board[data-mobile="stage"] > .stage-col,
		.board[data-mobile="side"] > .side-col { display: flex; }
		.mobile-nav {
			display: grid;
			grid-template-columns: repeat(3, 1fr);
			background: #181c2c;
			border-top: 2px solid var(--g-edge);
			padding-bottom: env(safe-area-inset-bottom);
		}
		.mobile-nav button {
			all: unset;
			display: flex;
			flex-direction: column;
			align-items: center;
			gap: 4px;
			padding: 8px 4px 10px;
			color: var(--g-muted);
			cursor: pointer;
			font-size: 8px;
		}
		.mobile-nav .ico { font-size: 20px; line-height: 1; }
		.mobile-nav button.on { color: var(--g-text); box-shadow: inset 0 3px 0 var(--g-red); }
	}
</style>
