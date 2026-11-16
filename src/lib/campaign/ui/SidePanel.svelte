<script lang="ts" module>
	export type SideTab = "pc" | "bag" | "dex" | "friends"
	/** dock icons are the game's own item sprites (owner: the emoji icons looked bad) */
	export const itemIcon = (id: string) => `/assets/items/${id}/sprite.png`
	export const SIDE_TABS: { id: SideTab, label: string, ico: string }[] = [
		{ id: "pc", label: "PC", ico: itemIcon("nest-ball") },
		{ id: "bag", label: "Bag", ico: itemIcon("potion") },
		{ id: "dex", label: "Dex", ico: itemIcon("scope-lens") },
		{ id: "friends", label: "Friends", ico: itemIcon("friend-ball") },
	]
</script>

<script lang="ts">
	// PC / Bag / Dex / Friends open on demand (owner: small and old devices struggle with everything on screen at once).
	// A plain fixed overlay, not a modal <dialog>, so the Pokémon summary, info popups and toasts still open above it.
	import type { OwnedPokemon } from "../types"
	import PcPanel from "./PcPanel.svelte"
	import BagPanel from "./BagPanel.svelte"
	import DexPanel from "./DexPanel.svelte"
	import FriendsPanel from "./FriendsPanel.svelte"

	let { tab = $bindable(), onclose, onselect }: { tab: SideTab, onclose: () => void, onselect: (p: OwnedPokemon) => void } = $props()

	const onkey = (ev: KeyboardEvent) => {
		// leave Escape to a dialog (summary / info popup) open above this panel
		if (ev.key === "Escape" && !document.querySelector("dialog[open]")) onclose()
	}
</script>

<svelte:window onkeydown={onkey} />

<div class="scrim" role="presentation" onclick={onclose}></div>
<section class="sidepanel panel" aria-label={SIDE_TABS.find((t) => t.id === tab)?.label}>
	<header class="head">
		<div class="tabs" role="tablist">
			{#each SIDE_TABS as t (t.id)}
				<button role="tab" class="tab px" aria-selected={tab === t.id} onclick={() => tab = t.id}>{t.label}</button>
			{/each}
		</div>
		<button class="btn ghost close" onclick={onclose} aria-label="Close">✕</button>
	</header>
	<div class="body">
		{#if tab === "pc"}<PcPanel {onselect} />{:else if tab === "bag"}<BagPanel />{:else if tab === "friends"}<FriendsPanel />{:else}<DexPanel />{/if}
	</div>
</section>

<style>
	.scrim { position: fixed; inset: 0; z-index: 30; background: rgb(5 6 12 / 0.7); }
	.sidepanel {
		position: fixed; z-index: 31; left: 50%; top: 50%; transform: translate(-50%, -50%);
		width: min(760px, calc(100vw - 24px));
		height: min(900px, calc(100vh - 24px));
		height: min(900px, calc(100dvh - 24px));
		display: flex; flex-direction: column; overflow: hidden;
		box-shadow: 0 0 0 2px var(--g-line), 0 12px 40px rgb(0 0 0 / 0.6);
	}
	.head { display: flex; align-items: stretch; border-bottom: 2px solid var(--g-edge); }
	.tabs { display: flex; flex: 1; min-width: 0; }
	.tab {
		all: unset; flex: 1; text-align: center; padding: 12px 6px 10px; font-size: 11px !important; cursor: pointer;
		color: var(--g-muted); border-bottom: 3px solid transparent;
	}
	.tab[aria-selected="true"] { color: var(--g-text); border-bottom-color: var(--g-red); background: var(--g-panel-2); }
	.tab:focus-visible { outline: 2px solid var(--g-gold); outline-offset: -2px; }
	.close { margin: 4px 6px; flex: none; }
	.body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; }
	.body > :global(*) { flex: 1; }
	@media (max-width: 760px) {
		.sidepanel { inset: 0; left: 0; top: 0; transform: none; width: 100%; height: 100%; border-radius: 0; padding-bottom: env(safe-area-inset-bottom); }
		.tab { font-size: 9px !important; padding: 12px 2px 10px; }
	}
</style>
