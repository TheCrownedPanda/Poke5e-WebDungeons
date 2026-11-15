// Themed NPC trainers from familiar trainer classes (owner request), each with matching sprites from the local
// trainer catalog (static/assets/trainers) and a team theme: types, optional signature species and strength cap.
// These are DM conveniences, not rules; the generator still uses Poke5e species data and levelling.

export type Archetype = {
	id: string,
	label: string,
	/** sprite ids or prefixes in static/assets/trainers */
	sprites: string[],
	/** team draws from species of any of these types ("" = any type) */
	types: string[],
	/** favourite species, tried first when they fit the level range */
	signature?: string[],
	/** cap on species SR (keeps Youngsters' teams humble) */
	maxSr?: number,
	/** shift added to the level range (Ace Trainers and leaders run stronger) */
	levelShift?: number,
	/** choose the type in the form (Gym Leader, Elite Four) */
	pickType?: boolean,
	names: string[],
}

export const ARCHETYPES: Archetype[] = [
	{ id: "youngster", label: "Youngster", sprites: ["youngster"], types: ["normal", "bug", "flying"], signature: ["rattata", "pidgey", "spearow", "sentret", "zigzagoon", "bidoof", "patrat", "yungoos", "skwovet"], maxSr: 2, levelShift: -1, names: ["Joey", "Ben", "Calvin", "Tyler", "Mikey", "Jimmy"] },
	{ id: "lass", label: "Lass", sprites: ["lass"], types: ["normal", "fairy", "grass"], signature: ["clefairy", "jigglypuff", "oddish", "skitty", "marill", "buneary", "flabebe"], maxSr: 3, names: ["Haley", "Dana", "Robin", "Miriam", "Ellen"] },
	{ id: "bug-catcher", label: "Bug Catcher", sprites: ["bugcatcher"], types: ["bug"], signature: ["caterpie", "weedle", "metapod", "kakuna", "wurmple", "scatterbug", "grubbin", "blipbug"], maxSr: 3, names: ["Rick", "Doug", "Wade", "Arnie", "Greg"] },
	{ id: "hiker", label: "Hiker", sprites: ["hiker"], types: ["rock", "ground", "fighting"], signature: ["geodude", "onix", "machop", "nosepass", "roggenrola", "rolycoly"], names: ["Marcos", "Clark", "Eric", "Lenny", "Russell"] },
	{ id: "swimmer", label: "Swimmer", sprites: ["swimmer"], types: ["water"], names: ["Luis", "Kirk", "Dana", "Tara", "Marina"] },
	{ id: "fisherman", label: "Fisherman", sprites: ["fisherman"], types: ["water"], signature: ["magikarp", "goldeen", "tentacool", "remoraid", "barboach", "finneon", "arrokuda"], names: ["Wade", "Ned", "Elliot", "Andrew", "Hank"] },
	{ id: "bird-keeper", label: "Bird Keeper", sprites: ["birdkeeper"], types: ["flying"], names: ["Abe", "Perry", "Toby", "Jose", "Vance"] },
	{ id: "camper", label: "Camper / Picnicker", sprites: ["camper", "picnicker"], types: ["grass", "normal", "bug", "ground"], names: ["Liam", "Gina", "Ethan", "Kelsey", "Shane"] },
	{ id: "black-belt", label: "Black Belt", sprites: ["blackbelt"], types: ["fighting"], signature: ["machop", "mankey", "makuhita", "meditite", "riolu", "timburr", "mienfoo", "hitmonlee", "hitmonchan"], names: ["Koichi", "Hideki", "Takashi", "Kiyo", "Nob"] },
	{ id: "psychic", label: "Psychic", sprites: ["psychic"], types: ["psychic"], names: ["Johan", "Tyron", "Cameron", "Preston", "Alexis"] },
	{ id: "hex-maniac", label: "Hex Maniac / Channeler", sprites: ["hexmaniac", "channeler"], types: ["ghost"], signature: ["gastly", "misdreavus", "shuppet", "duskull", "drifloon", "litwick"], names: ["Tamara", "Valerie", "Hope", "Patricia", "Ruth"] },
	{ id: "beauty", label: "Beauty", sprites: ["beauty"], types: ["fairy", "water", "grass", "normal"], names: ["Bridget", "Olivia", "Lola", "Tamia", "Victoria"] },
	{ id: "poke-maniac", label: "PokéManiac", sprites: ["pokemaniac"], types: ["dragon", "ground", "rock"], signature: ["cubone", "slowpoke", "lickitung", "nidoran-m", "rhyhorn", "larvitar"], names: ["Mark", "Brent", "Ron", "Ethan", "Shane"] },
	{ id: "scientist", label: "Scientist", sprites: ["scientist"], types: ["electric", "poison", "steel"], signature: ["magnemite", "voltorb", "porygon", "koffing", "grimer"], names: ["Ted", "Jose", "Marc", "Ross", "Braydon"] },
	{ id: "sailor", label: "Sailor", sprites: ["sailor"], types: ["water", "fighting"], signature: ["machop", "tentacool", "shellder", "wingull", "krabby"], names: ["Huey", "Dylan", "Phillip", "Leonard", "Edmond"] },
	{ id: "biker", label: "Biker", sprites: ["biker"], types: ["poison", "dark"], signature: ["koffing", "grimer", "trubbish", "croagunk", "stunky"], names: ["Jared", "Malik", "Lukas", "Isaac", "Charles"] },
	{ id: "gentleman", label: "Gentleman / Veteran", sprites: ["gentleman", "veteran"], types: ["normal", "fire", "psychic", "steel"], signature: ["growlithe", "persian", "furfrou", "lillipup"], levelShift: 1, names: ["Arthur", "Thomas", "Brooks", "Alfred", "Preston"] },
	{ id: "ace-trainer", label: "Ace Trainer", sprites: ["acetrainer"], types: [""], levelShift: 2, names: ["Jake", "Quinn", "Lois", "Sara", "Zane"] },
	{ id: "rocket-grunt", label: "Team Rocket Grunt", sprites: ["rocketgrunt", "rocketgruntf"], types: ["poison", "dark", "normal"], signature: ["rattata", "zubat", "ekans", "koffing", "grimer", "meowth", "drowzee"], names: ["Grunt"] },
	{ id: "aqua-grunt", label: "Team Aqua Grunt", sprites: ["aquagrunt", "aquagruntf"], types: ["water", "dark"], signature: ["poochyena", "carvanha", "wailmer", "zubat"], names: ["Grunt"] },
	{ id: "magma-grunt", label: "Team Magma Grunt", sprites: ["magmagrunt", "magmagruntf"], types: ["fire", "ground", "dark"], signature: ["poochyena", "numel", "baltoy", "zubat"], names: ["Grunt"] },
	{ id: "galactic-grunt", label: "Team Galactic Grunt", sprites: ["galacticgrunt", "galacticgruntf"], types: ["poison", "dark", "normal"], signature: ["glameow", "stunky", "croagunk", "zubat", "bronzor"], names: ["Grunt"] },
	{ id: "plasma-grunt", label: "Team Plasma Grunt", sprites: ["plasmagrunt", "plasmagruntf"], types: ["dark", "normal", "poison"], signature: ["purrloin", "patrat", "trubbish", "sandile", "watchog"], names: ["Grunt"] },
	{ id: "skull-grunt", label: "Team Skull Grunt", sprites: ["skullgrunt", "skullgruntf"], types: ["poison", "dark", "bug"], signature: ["zubat", "salandit", "mareanie", "yungoos", "drowzee"], names: ["Grunt"] },
	{ id: "gym-leader", label: "Gym Leader (pick type)", sprites: [], types: [], pickType: true, levelShift: 2, names: ["Leader"] },
	{ id: "elite-four", label: "Elite Four (pick type)", sprites: ["bruno", "karen", "agatha", "lance", "grimsley", "lorelei", "will", "koga"], types: [], pickType: true, levelShift: 4, names: ["Elite"] },
]

/** Gym leaders whose sprites fit each type. */
export const GYM_LEADERS: Record<string, string[]> = {
	rock: ["brock", "roxanne", "grant"], water: ["misty", "wallace", "nessa", "crasher-wake"], electric: ["ltsurge", "wattson", "volkner", "elesa"],
	grass: ["erika", "gardenia", "milo", "ramos"], poison: ["koga", "janine", "roxie"], psychic: ["sabrina", "tate", "liza"],
	fire: ["blaine", "flannery", "kabu"], ground: ["giovanni", "clay"], flying: ["falkner", "winona", "skyla"], bug: ["bugsy", "burgh", "viola"],
	normal: ["whitney", "norman"], ghost: ["morty", "fantina"], fighting: ["chuck", "brawly", "maylene", "korrina"],
	steel: ["jasmine", "byron"], ice: ["pryce", "candice", "wulfric"], dragon: ["clair", "drayden", "raihan"], dark: ["piers", "grimsley"],
	fairy: ["valerie", "opal"],
}

/** Sprite ids that match an archetype (exact ids and "<prefix>-…" variants), resolved against the catalog. */
export function archetypeSprites(a: Archetype, catalog: string[], type = ""): string[] {
	const wanted = a.id === "gym-leader" ? (GYM_LEADERS[type] ?? []) : a.sprites
	const out = catalog.filter((id) => wanted.some((w) => id === w || id.startsWith(`${w}-`)))
	return out.length ? out : catalog.filter((id) => wanted.some((w) => id.startsWith(w)))
}
