// Everything opens inside the game window (owner request): Pokédex entries, items, moves, abilities as popups;
// rules and credits in an in-app reference overlay. Nothing navigates away or opens a new tab.
export type PopupTarget =
	| { kind: "species", id: string }
	| { kind: "item", id: string, usable?: boolean, beforeUse?: () => Promise<string | null> }
	| { kind: "move", id: string }
	| { kind: "ability", id: string }
	| { kind: "reference", path: string, title: string }

class PopupState {
	stack = $state<PopupTarget[]>([])
	get current(): PopupTarget | null { return this.stack.at(-1) ?? null }
	open(t: PopupTarget) { this.stack = [...this.stack, t] }
	back() { this.stack = this.stack.slice(0, -1) }
	close() { this.stack = [] }
}

export const popup = new PopupState()
