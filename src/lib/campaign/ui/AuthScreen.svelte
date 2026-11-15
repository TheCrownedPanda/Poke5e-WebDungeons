<script lang="ts">
	import { sessionState as s } from "../session.svelte"

	type Mode = "signin" | "join" | "setup" | "forgot"
	let mode = $state<Mode>(s.needsSetup ? "setup" : "signin")
	let username = $state("")
	let displayName = $state("")
	let password = $state("")
	let code = $state("")
	let campaignName = $state<string | null>(null)
	let error = $state<string | null>(null)
	let busy = $state(false)

	const fromUrl = typeof window !== "undefined" ? new URL(window.location.href).searchParams.get("invite") : null
	if (fromUrl && !s.needsSetup) {
		mode = "join"
		code = fromUrl.toUpperCase()
	}

	$effect(() => {
		const c = code.trim()
		if (mode !== "join" || c.length < 6) { campaignName = null; return }
		s.checkInvite(c).then((name) => { if (code.trim() === c) campaignName = name })
	})

	const submit = async (e: SubmitEvent) => {
		e.preventDefault()
		busy = true
		error = mode === "signin"
			? await s.signIn(username, password)
			: mode === "forgot"
				? await s.masterReset(username, code, password)
				: await s.signUp({ username, displayName, password, inviteCode: mode === "join" ? code : undefined })
		busy = false
	}
</script>

<div class="title-screen">
	<div class="logo-wrap" aria-hidden="true">
		<span class="big-ball"></span>
	</div>
	<h1 class="px">Table<br />Companion</h1>
	<p class="tag px">A Poke5e campaign</p>

	<form class="panel box" onsubmit={submit}>
		{#if mode === "setup"}
			<h2 class="px">New server</h2>
			<p class="hint">No accounts exist yet. The first account is the Dungeon Master and can create campaigns and invite players.</p>
		{:else if mode === "join"}
			<h2 class="px">Join a campaign</h2>
		{:else if mode === "forgot"}
			<h2 class="px">Reset password</h2>
			<p class="hint">Ask your DM for the master reset code, then choose a new password.</p>
		{:else}
			<h2 class="px">Sign in</h2>
		{/if}

		{#if mode === "join"}
			<label>
				<span class="px">Invite code</span>
				<input bind:value={code} autocomplete="off" autocapitalize="characters" required maxlength="12" />
				{#if campaignName}<small class="ok">Joining “{campaignName}”</small>{:else if code.trim().length >= 6}<small class="bad">Code not recognised</small>{/if}
			</label>
		{/if}

		<label>
			<span class="px">Username</span>
			<input bind:value={username} autocomplete="username" autocapitalize="none" required />
		</label>
		{#if mode === "forgot"}
			<label>
				<span class="px">Master reset code</span>
				<input bind:value={code} autocomplete="off" autocapitalize="none" required />
			</label>
		{/if}
		{#if mode === "join" || mode === "setup"}
			<label>
				<span class="px">Display name</span>
				<input bind:value={displayName} placeholder="What the table calls you" />
			</label>
		{/if}
		<label>
			<span class="px">{mode === "forgot" ? "New password" : "Password"}</span>
			<input type="password" bind:value={password} autocomplete={mode === "signin" ? "current-password" : "new-password"} required minlength="6" />
		</label>

		{#if error}<p class="error" role="alert">{error}</p>{/if}

		<button class="btn red" type="submit" disabled={busy || (mode === "join" && !campaignName)}>
			{busy ? "…" : mode === "signin" ? "Continue" : mode === "setup" ? "Create DM account" : mode === "forgot" ? "Reset and sign in" : "Create account"}
		</button>

		{#if mode === "signin"}
			<button type="button" class="link px" onclick={() => { mode = "join"; error = null; code = "" }}>Have an invite code?</button>
			<button type="button" class="link px" onclick={() => { mode = "forgot"; error = null; code = "" }}>Forgot password?</button>
		{:else if mode === "join" || mode === "forgot"}
			<button type="button" class="link px" onclick={() => { mode = "signin"; error = null }}>Back to sign in</button>
		{/if}
	</form>
</div>

<style>
	.title-screen {
		margin: auto;
		width: min(420px, 100%);
		padding: 24px 16px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
		overflow-y: auto;
	}
	.logo-wrap { animation: bob 2.4s steps(6) infinite; }
	.big-ball {
		display: block;
		width: 72px; height: 72px; border-radius: 50%;
		background: linear-gradient(var(--g-red) 0 45%, var(--g-edge) 45% 55%, #f2f2f2 55%);
		border: 4px solid var(--g-edge);
		position: relative;
		box-shadow: 0 8px 0 rgb(0 0 0 / 0.35);
	}
	.big-ball::after { content: ""; position: absolute; inset: 22px; border-radius: 50%; background: #f2f2f2; border: 4px solid var(--g-edge); }
	h1 { font-size: 22px; line-height: 1.35; text-align: center; margin: 8px 0 0; text-shadow: 0 4px 0 var(--g-red-dark); }
	.tag { font-size: 8px; color: var(--g-muted); margin: 0 0 8px; }
	.box { width: 100%; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
	h2 { font-size: 11px; margin: 0; color: var(--g-gold); }
	.hint { margin: 0; color: var(--g-muted); font-size: 14px; }
	label { display: flex; flex-direction: column; gap: 6px; }
	label > span { font-size: 8px; color: var(--g-muted); text-transform: uppercase; }
	small.ok { color: var(--g-mint); }
	small.bad { color: var(--g-red); }
	.error { margin: 0; color: #fff; background: var(--g-red-dark); padding: 8px 10px; border-radius: 4px; font-size: 14px; }
	.link { all: unset; cursor: pointer; font-size: 8px; color: var(--g-sky); text-align: center; padding: 8px; }
	.link:hover { text-decoration: underline; }
	@keyframes bob { 50% { transform: translateY(-6px); } }
	@media (prefers-reduced-motion: reduce) { .logo-wrap { animation: none; } }
</style>
