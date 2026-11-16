<script lang="ts">
	import "@fontsource/press-start-2p/400.css"
	import "$lib/campaign/ui/theme.css"
	import { onMount } from "svelte"
	import { game } from "$lib/campaign/store.svelte"
	import PartyPanel from "$lib/campaign/ui/PartyPanel.svelte"
	import SidePanel, { itemIcon, SIDE_TABS, type SideTab } from "$lib/campaign/ui/SidePanel.svelte"
	import PokemonSheet from "$lib/campaign/ui/PokemonSheet.svelte"
	import BattleScreen from "$lib/campaign/ui/BattleScreen.svelte"
	import { battle } from "$lib/campaign/battle.svelte"
	import { maps } from "$lib/campaign/maps.svelte"
	import { uiScale, UI_SCALES } from "$lib/campaign/uiScale.svelte"
	import MapView from "$lib/campaign/ui/MapView.svelte"
	import WorldView from "$lib/campaign/ui/WorldView.svelte"
	import { world } from "$lib/campaign/world.svelte"
	import TrainerHome from "$lib/campaign/ui/TrainerHome.svelte"
	import AuthScreen from "$lib/campaign/ui/AuthScreen.svelte"
	import CampaignGate from "$lib/campaign/ui/CampaignGate.svelte"
	import CampaignPanel from "$lib/campaign/ui/CampaignPanel.svelte"
	import TrainerSetup from "$lib/campaign/ui/TrainerSetup.svelte"
	import InfoPopup from "$lib/campaign/ui/InfoPopup.svelte"
	import { popup } from "$lib/campaign/popup.svelte"
	import DmConsole from "$lib/campaign/ui/DmConsole.svelte"
	import { sessionState as s } from "$lib/campaign/session.svelte"
	import type { OwnedPokemon } from "$lib/campaign/types"
	import { Url } from "$lib/site/url"

	type MobileView = "party" | "stage"

	let sideTab = $state<SideTab>("pc")
	/** PC / Bag / Dex / Friends open on demand instead of always taking a column */
	let sideOpen = $state(false)
	let mobileView = $state<MobileView>("stage")
	let selected = $state<string | null>(null)
	let menuOpen = $state(false)
	let campaignOpen = $state(false)
	let dmView = $state<"board" | "console">("board")
	let mapOpen = $state(false)
	let worldOpen = $state(false)

	onMount(() => { s.init(); uiScale.init() })
	// Live battles: everyone watches the campaign; players are taken straight into an encounter they are part of.
	$effect(() => {
		if (s.currentId) void battle.watch(s.currentId)
	})
	// Shared map: everyone follows the map the DM has on show; players get a nudge when it changes.
	$effect(() => {
		if (s.currentId) void maps.watch(s.currentId)
	})
	// Overworld: the DM's active region and everyone's position on it
	$effect(() => {
		if (s.currentId) void world.watch(s.currentId)
	})
	// the DM switching the World off closes it for players
	$effect(() => {
		if (worldOpen && !s.isDm && !(world.enabled && world.region)) worldOpen = false
	})
	// a battle that starts while walking (wild Pokémon) takes over the screen
	$effect(() => {
		const me = game.trainer?.id
		if (worldOpen && !s.isDm && me && battle.view?.encounter.status === "active" && battle.view.encounter.participants.includes(me)) { worldOpen = false; mobileView = "stage" }
	})
	$effect(() => {
		if (maps.changedAt && !s.isDm && !mapOpen) game.notify(`The DM put up a map: ${maps.current?.name ?? "Map"}. Tap Map to see it.`)
	})
	$effect(() => {
		const me = game.trainer?.id
		if (s.isDm || !me) return
		// a player watching someone else's battle is still taken into their own when it starts
		if (battle.openId && (battle.view?.encounter.participants.includes(me) ?? true)) return
		const mine = battle.live.find((e) => e.participants.includes(me))
		if (mine && mine.id !== battle.openId) { void battle.open(mine.id); mobileView = "stage" }
	})
	// Load the board for whichever account + campaign is active.
	$effect(() => {
		const uid = s.profile?.user_id
		const current = s.current
		if (uid && current) void game.init({ campaignId: current.campaign_id, userId: uid, isDm: current.role === "dm", settings: current.campaigns.settings })
	})

	const select = (p: OwnedPokemon) => selected = p.id
	const openSide = (t: SideTab) => { sideTab = t; sideOpen = true }
</script>

<svelte:head>
	<title>Poke Dungeons</title>
	<meta name="application-name" content="Poke Dungeons" />
	<meta name="apple-mobile-web-app-title" content="Poke Dungeons" />
	<meta name="theme-color" content="#10121b" />
</svelte:head>

<div class="game">
	<header class="topbar">
		<div class="brand">
			<span class="logo" aria-hidden="true"></span>
			<span class="px title">Poke Dungeons</span>
		</div>
		{#if s.isDm && s.current}
			<div class="viewswitch px" role="tablist" aria-label="DM view">
				<button role="tab" aria-selected={dmView === "board"} onclick={() => dmView = "board"}>Board</button>
				<button role="tab" aria-selected={dmView === "console"} onclick={() => dmView = "console"}>Console</button>
			</div>
		{/if}
		<div class="status px">
			{#if s.current}
				<button class="pill campaign" onclick={() => campaignOpen = true} title="Campaign">
					{s.current.campaigns.name}{#if s.isDm} <span class="dm">DM</span>{/if}
				</button>
			{/if}
			{#if s.current && game.data}
				<button class="pill mapbtn" class:new={!!maps.currentId} onclick={() => mapOpen = true} aria-label="Open the map">🗺 Map</button>
				{#if s.isDm || (world.enabled && world.region)}<button class="pill mapbtn" class:new={!!world.region && world.enabled} onclick={() => worldOpen = true} aria-label="Open the world">🧭 World</button>{/if}
			{/if}
			{#if game.trainer && s.current}
				<span class="pill gold">₽{game.trainer.money.toLocaleString()}</span>
			{/if}
		</div>
		<div class="menu-wrap">
			<button class="btn ghost" aria-expanded={menuOpen} aria-controls="game-menu" onclick={() => menuOpen = !menuOpen}>Menu</button>
			{#if menuOpen}
				<nav id="game-menu" class="menu panel">
					{#if s.current}<button class="menu-item" onclick={() => { menuOpen = false; campaignOpen = true }}>Campaign &amp; players</button>{/if}
					<div class="menu-item scale" role="group" aria-label="Display size">
						<span>Display size</span>
						<span class="opts">{#each UI_SCALES as o (o.id)}<button class:on={uiScale.choice === o.id} aria-pressed={uiScale.choice === o.id} onclick={() => uiScale.set(o.id)}>{o.label}</button>{/each}</span>
					</div>
					{#if s.session}<button class="menu-item" onclick={() => { menuOpen = false; s.signOut() }}>Sign out</button>{/if}
					<button class="menu-item" onclick={() => { menuOpen = false; popup.open({ kind: "reference", path: Url.rules.all(), title: "Rules" }) }}>Rules</button>
					<button class="menu-item" onclick={() => { menuOpen = false; popup.open({ kind: "reference", path: Url.pokemon(), title: "Pokémon reference" }) }}>Pokémon reference</button>
					<button class="menu-item" onclick={() => { menuOpen = false; popup.open({ kind: "reference", path: Url.moves(), title: "Moves reference" }) }}>Moves reference</button>
					<button class="menu-item" onclick={() => { menuOpen = false; popup.open({ kind: "reference", path: Url.items(), title: "Items reference" }) }}>Items reference</button>
					<button class="menu-item" onclick={() => { menuOpen = false; popup.open({ kind: "reference", path: Url.credits(), title: "Credits" }) }}>Credits</button>
				</nav>
			{/if}
		</div>
	</header>

	{#if s.error}
		<p class="fatal panel">{s.error}</p>
	{:else if !s.ready}
		<p class="loading px">Loading…</p>
	{:else if !s.session}
		<AuthScreen />
	{:else if !s.current}
		<CampaignGate />
	{:else if game.error}
		<p class="fatal panel">Couldn't load the game: {game.error}</p>
	{:else if s.isDm && dmView === "console" && game.data}
		<DmConsole />
	{:else if !game.loading && !game.trainer && (game.needsTrainer || (game.isDm && game.trainers.length === 0))}
		<TrainerSetup />
	{:else if !game.trainer}
		<p class="loading px">Loading…</p>
	{:else}
		<main class="board" data-mobile={mobileView}>
			<div class="col party-col"><PartyPanel onselect={select} /></div>

			<div class="col stage-col">
				{#if battle.view && !s.isDm}<BattleScreen />{:else}<TrainerHome />{/if}
			</div>
		</main>

		<nav class="dock" aria-label="Screens">
			<button class="phone" class:on={!sideOpen && mobileView === "party"} onclick={() => { sideOpen = false; mobileView = "party" }}><img class="ico" src={itemIcon("poke-ball")} alt="" width="28" height="28" /><span class="px">Party</span></button>
			<button class="phone" class:on={!sideOpen && mobileView === "stage"} onclick={() => { sideOpen = false; mobileView = "stage" }}><img class="ico" src={itemIcon(battle.view && !s.isDm ? "quick-ball" : "heal-ball")} alt="" width="28" height="28" /><span class="px">{battle.view && !s.isDm ? "Battle" : "Home"}</span></button>
			{#each SIDE_TABS as t (t.id)}
				<button class:on={sideOpen && sideTab === t.id} onclick={() => openSide(t.id)}><img class="ico" src={t.ico} alt="" width="28" height="28" /><span class="px">{t.label}</span></button>
			{/each}
		</nav>
		{#if sideOpen}<SidePanel bind:tab={sideTab} onclose={() => sideOpen = false} onselect={select} />{/if}
	{/if}

	{#if campaignOpen}
		<CampaignPanel onclose={() => campaignOpen = false} />
	{/if}

	{#if selected}
		<PokemonSheet pokemonId={selected} onclose={() => selected = null} />
	{/if}

	{#if mapOpen}<MapView onclose={() => mapOpen = false} />{/if}
	{#if worldOpen}<WorldView onclose={() => worldOpen = false} />{/if}

	<InfoPopup />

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
	.mapbtn { cursor: pointer; color: var(--g-text); font: inherit; flex: none; }
	.mapbtn.new { border-color: var(--g-sky); }
	.mapbtn:hover { background: var(--g-panel-3); }
	.menu-wrap { position: relative; }
	.menu { position: absolute; right: 0; top: calc(100% + 8px); display: flex; flex-direction: column; min-width: 200px; padding: 6px; z-index: 20; }
	.menu-item { all: unset; cursor: pointer; padding: 10px; color: var(--g-text); text-decoration: none; border-radius: 4px; }
	.menu-item:hover { background: var(--g-panel-3); }
	.menu-item.scale { cursor: default; display: flex; flex-direction: column; gap: 6px; }
	.menu-item.scale:hover { background: none; }
	.scale .opts { display: flex; border: 2px solid var(--g-edge); border-radius: 4px; overflow: hidden; }
	.scale .opts button { all: unset; cursor: pointer; flex: 1; text-align: center; padding: 6px 4px; font-size: 12px; background: var(--g-panel-2); color: var(--g-muted); }
	.scale .opts button.on { background: var(--g-red); color: #fff; }
	.scale .opts button:focus-visible { outline: 2px solid var(--g-gold); outline-offset: -2px; }
	.campaign { cursor: pointer; color: var(--g-text); font: inherit; max-width: 40vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.campaign .dm { color: var(--g-red); margin-left: 6px; }
	.viewswitch { display: flex; flex: none; border: 2px solid var(--g-edge); border-radius: 4px; overflow: hidden; }
	.status { min-width: 0; overflow: hidden; }
	.viewswitch button { all: unset; cursor: pointer; font-size: 8px; padding: 9px 12px; color: var(--g-muted); background: var(--g-panel-2); }
	.viewswitch button[aria-selected="true"] { background: var(--g-red); color: #fff; }
	.viewswitch button:focus-visible { outline: 2px solid var(--g-gold); outline-offset: -2px; }

	.board {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(250px, 320px) 1fr;
		gap: 16px;
		padding: 16px;
		max-width: 1280px;
		width: 100%;
		margin: 0 auto;
	}
	.col { min-height: 0; display: flex; flex-direction: column; }
	.party-col > :global(*) { flex: 1; }
	.stage-col { overflow-y: auto; }

	/* the dock: PC / Bag / Dex / Friends (plus Party / Home on phones) */
	.dock {
		display: flex; justify-content: center; gap: 4px;
		background: #181c2c; border-top: 2px solid var(--g-edge);
		padding: 0 8px env(safe-area-inset-bottom);
	}
	.dock button {
		all: unset; display: flex; align-items: center; gap: 8px; padding: 10px 18px;
		color: var(--g-muted); cursor: pointer; font-size: 9px;
	}
	.dock button:hover { color: var(--g-text); background: var(--g-panel-2); }
	.dock button:focus-visible { outline: 2px solid var(--g-gold); outline-offset: -2px; }
	.dock .ico { width: 28px; height: 28px; image-rendering: pixelated; object-fit: contain; }
	.dock button.on { color: var(--g-text); box-shadow: inset 0 3px 0 var(--g-red); }
	.dock .phone { display: none; }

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
		.board { overflow-y: auto; }
	}

	@media (max-width: 760px) {
		.topbar { padding: 8px 12px; }
		.title { display: none; }
		.board { display: flex; flex-direction: column; padding: 12px 16px; overflow: hidden; }
		.board > .col { display: none; flex: 1; }
		.board[data-mobile="party"] > .party-col,
		.board[data-mobile="stage"] > .stage-col { display: flex; }
		.dock { display: grid; grid-template-columns: repeat(6, 1fr); gap: 0; padding: 0 0 env(safe-area-inset-bottom); }
		.dock .phone { display: flex; }
		.dock button { flex-direction: column; gap: 4px; padding: 8px 2px 10px; font-size: 7px; justify-content: center; }
		.dock .ico { width: 30px; height: 30px; }
	}
</style>
