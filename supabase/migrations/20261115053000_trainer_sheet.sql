-- Trainer stat sheets: players edit their own sheet (ability scores, proficiencies, path, specializations, origin,
-- feats, notes) like their character sheet at the table; level, XP, money, Pokédex, ownership and party size stay
-- DM-only. Every sheet edit is in the DM's change log (with undo).
create or replace function companion.guard_trainer_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	new.updated_at := now();
	if companion.is_dm(old.campaign_id) or auth.uid() is null or current_setting('companion.bypass_guard', true) = 'on' then
		return new;
	end if;
	if new.campaign_id is distinct from old.campaign_id
		or new.owner_id is distinct from old.owner_id
		or new.level is distinct from old.level
		or new.exp is distinct from old.exp
		or new.money is distinct from old.money
		or new.pokedex is distinct from old.pokedex
		or new.party_size is distinct from old.party_size
		or new.source_ref is distinct from old.source_ref then
		raise exception 'Only the DM can change that.' using errcode = '42501';
	end if;
	return new;
end
$$;
