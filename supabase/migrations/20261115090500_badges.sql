-- Gym badges (brief: "money, inventory, badges or milestones"). Stored on the trainer sheet (sheet.badges) so they
-- travel with campaign backups and the change log, but only the DM can award or remove them: a player's sheet save
-- always keeps the badges that are already on the server (so a stale sheet open on a phone can't undo an award).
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
	new.sheet := (coalesce(new.sheet, '{}'::jsonb) - 'badges')
		|| case when old.sheet ? 'badges' then jsonb_build_object('badges', old.sheet -> 'badges') else '{}'::jsonb end;
	return new;
end
$$;
