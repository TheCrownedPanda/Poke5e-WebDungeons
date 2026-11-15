import type { OwnedPokemon } from "../types"

export const DRAG_TYPE = "application/x-pokemon-id"

export function startDrag(e: DragEvent, p: OwnedPokemon) {
	if (!e.dataTransfer) return
	e.dataTransfer.setData(DRAG_TYPE, p.id)
	e.dataTransfer.effectAllowed = "move"
}

export function readDrag(e: DragEvent): string | null {
	return e.dataTransfer?.getData(DRAG_TYPE) || null
}
