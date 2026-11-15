export const TYPE_COLORS: Record<string, string> = {
	normal: "#9a9a78", fire: "#ee7a3a", water: "#5a8ef0", electric: "#e8c22c", grass: "#6cbf4a", ice: "#7ccfcf",
	fighting: "#c0362c", poison: "#9c46a0", ground: "#d8b45a", flying: "#9a86ec", psychic: "#f2557f", bug: "#a2b524",
	rock: "#b39c3a", ghost: "#6c5894", dragon: "#6c3cf2", dark: "#6c5848", steel: "#a8a8c4", fairy: "#e48fae",
}

export const typeColor = (t: string) => TYPE_COLORS[t] ?? "#777"
