<script lang="ts">
	import { StaticPage, Title } from "$lib/ui/layout"

	// Built from static/unofficial/*/attribution.json. Update when Fakémon art is added.
	const fakemonArt = [
		{ fakemon: "Aereon", author: "Nyjee", link: "https://www.deviantart.com/nyjee/gallery" },
		{ fakemon: "Belseraph", author: "DayBreakMachine", link: "https://www.instagram.com/p/BvOv5YZAjSl/" },
		{ fakemon: "Brawleon", author: "SplatterParrot", link: "https://www.deviantart.com/splatterparrot/gallery" },
		{ fakemon: "Drakeon", author: "Unknown (via pokemonpics101)", link: "https://pokemonpics101.tumblr.com/post/42908794437" },
		{ fakemon: "Droideon", author: "u/salomestrange", link: "https://www.reddit.com/r/fakemon/comments/ecphya/andreon_steelelectric_eeveelution_oc_description/" },
		{ fakemon: "Eeveon", author: "Wabatte-Meru", link: "https://www.deviantart.com/wabatte-meru/gallery" },
		{ fakemon: "Minereon", author: "badafra", link: "https://www.deviantart.com/badafra/gallery" },
		{ fakemon: "Pesteon", author: "SplatterParrot", link: "https://www.deviantart.com/splatterparrot/gallery" },
		{ fakemon: "Rookite", author: "Ryan James Elegado Valdez", link: "https://www.instagram.com/p/BV2boHKAPTu/" },
		{ fakemon: "Specteon", author: "Wabatte-Meru", link: "https://www.deviantart.com/wabatte-meru/gallery" },
		{ fakemon: "Terreon", author: "Wabatte-Meru", link: "https://www.deviantart.com/wabatte-meru/gallery" },
		{ fakemon: "Toxeon", author: "SplatterParrot", link: "https://www.deviantart.com/splatterparrot/gallery" },
	]
</script>

<Title value="Credits" />
<StaticPage title="Credits">
	<section>
		<p>This is a private, unofficial, non-commercial fan project for one gaming group. It has no public sign-up, no ads and no payments.</p>
	</section>

	<section>
		<h2>Poke5e</h2>
		<p>Built on <strong>Poke5e</strong> by <a href="https://auroratide.com" rel="noreferrer">Auroratide</a> (Timothy Foster): <a href="https://github.com/Auroratide/poke5e" rel="noreferrer">source on GitHub</a> · <a href="https://poke5e.app" rel="noreferrer">poke5e.app</a>.</p>
		<p>The Pokémon 5e homebrew rules and content are by the Poke5e community. Pokémon sprites were sourced through <a href="https://pokeapi.co" rel="noreferrer">PokéAPI</a>.</p>
		<p>Poke5e code is used under the ISC licence:</p>
		<blockquote><small>Copyright (c) 2021 Timothy Foster. Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.</small></blockquote>
	</section>

	<section>
		<h2>Fakémon art</h2>
		<ul>
			{#each fakemonArt as art}
				<li>{art.fakemon}: <a href={art.link} rel="noreferrer">{art.author}</a></li>
			{/each}
		</ul>
	</section>

	<section>
		<h2>Pokémon 5e Foundry module</h2>
		<p>Game data from the <a href="https://github.com/MissingGlitch/pokemon5e-foundry-module" rel="noreferrer">Pokémon 5e Foundry VTT module</a>. Lead developers: Moge and Missing Glitch. Contributors: Auroratide, Vik DaBom, Kytako, Estratega583 and Darkizard.</p>
		<blockquote><small>MIT License. Copyright (c) 2025 Missing Glitch. Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.</small></blockquote>
	</section>

	<section>
		<h2>Pokémon 5e Tools</h2>
		<p>Encounter, level scaling, loot, shop (including its Kanto Poké Mart and Celadon Dept. Store stock and custom shop items) and Pokédex logic from <a href="https://github.com/TheCrownedPanda/Pokemon5e-Tools-Module" rel="noreferrer">Pokémon 5e Tools</a> by TheCrownedPanda (ISC licence, Copyright (c) 2026 TheCrownedPanda). Its encounter algorithm and species, biome and region data come from Poke5e under the ISC licence, Copyright (c) 2021 Timothy Foster.</p>
		<blockquote><small>ISC License. Copyright (c) 2026 TheCrownedPanda. Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS.</small></blockquote>
	</section>

	<section>
		<h2>Sprites and art</h2>
		<ul>
			<li>Pokémon sprites and artwork: sourced through <a href="https://pokeapi.co" rel="noreferrer">PokéAPI</a>, as shipped with Poke5e.</li>
			<li>Trainer sprites (trainer icons and NPC trainers): <a href="https://play.pokemonshowdown.com/sprites/trainers/" rel="noreferrer">Pokémon Showdown</a> trainer sprite collection, stored locally.</li>
			<li>Item art for items added from the Pokémon 5e Foundry module: <a href="https://github.com/MissingGlitch/pokemon-images" rel="noreferrer">MissingGlitch/pokemon-images</a>, stored locally.</li>
		</ul>
		<p>All sprites and artwork depict characters and items owned by Nintendo, Game Freak and The Pokémon Company.</p>
	</section>

	<section>
		<h2>Trademarks</h2>
		<p>This is unofficial fan content. It is not affiliated with, approved or endorsed by Nintendo, Game Freak, The Pokémon Company or Wizards of the Coast. Pokémon and Pokémon character names are trademarks of Nintendo, Game Freak and The Pokémon Company. Dungeons &amp; Dragons is a trademark of Wizards of the Coast. Portions of the material may be property of these companies.</p>
	</section>
</StaticPage>
