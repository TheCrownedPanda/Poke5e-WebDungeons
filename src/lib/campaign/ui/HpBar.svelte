<script lang="ts">
	let { current, max, showNumbers = true, hidden = false }: { current: number, max: number, showNumbers?: boolean, hidden?: boolean } = $props()
	let ratio = $derived(max > 0 ? Math.max(0, Math.min(1, current / max)) : 0)
	let tone = $derived(ratio > 0.5 ? "high" : ratio > 0.2 ? "mid" : "low")
</script>

<div class="hp">
	<span class="label px">HP</span>
	<div class="track" role="meter" aria-label="Hit points" aria-valuemin={0} aria-valuemax={max} aria-valuenow={hidden ? undefined : current}>
		<div class="fill {tone}" style:width="{hidden ? 100 : ratio * 100}%" class:unknown={hidden}></div>
	</div>
	{#if showNumbers}
		<span class="nums px">{hidden ? "??" : current}/{hidden ? "??" : max}</span>
	{/if}
</div>

<style>
	.hp { display: flex; align-items: center; gap: 6px; }
	.label { font-size: 8px; color: var(--g-gold); }
	.track {
		flex: 1;
		height: 9px;
		background: #0b0d14;
		border: 2px solid var(--g-edge);
		border-radius: 3px;
		overflow: hidden;
	}
	.fill {
		height: 100%;
		transition: width 450ms steps(12), background-color 300ms;
		box-shadow: inset 0 2px 0 rgb(255 255 255 / 0.3);
	}
	.fill.high { background: var(--g-hp-high); }
	.fill.mid { background: var(--g-hp-mid); }
	.fill.low { background: var(--g-hp-low); }
	.fill.unknown { background: repeating-linear-gradient(90deg, #555c74 0 6px, #464c62 6px 12px); }
	.nums { font-size: 8px; color: var(--g-muted); min-width: 5.5em; text-align: right; }
</style>
