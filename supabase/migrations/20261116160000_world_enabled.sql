-- Owner: the overworld stays hidden from players unless the DM switches it on.
alter table public.campaign_world_state add column if not exists enabled boolean not null default false;

-- Entering needs the switch on (the DM can always look). Every other world action needs a position, and switching
-- the World off removes everyone's position, so nobody can keep walking.
create or replace function companion.world_enter_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	if not companion.is_dm(new.campaign_id) and not coalesce((select s.enabled from public.campaign_world_state s where s.campaign_id = new.campaign_id), false) then
		raise exception 'The World isn''t open to players yet.' using errcode = 'P0001';
	end if;
	return new;
end
$$;
drop trigger if exists world_enter_check on public.campaign_world_positions;
create trigger world_enter_check before insert or update on public.campaign_world_positions
	for each row execute function companion.world_enter_check();

create or replace function companion.world_switched_off() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	if not new.enabled then delete from public.campaign_world_positions where campaign_id = new.campaign_id; end if;
	return null;
end
$$;
drop trigger if exists world_switched_off on public.campaign_world_state;
create trigger world_switched_off after insert or update of enabled on public.campaign_world_state
	for each row execute function companion.world_switched_off();
