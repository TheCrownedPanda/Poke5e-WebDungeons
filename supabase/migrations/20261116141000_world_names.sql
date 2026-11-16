-- Everyone in the World sees each trainer's name and sprite, even when players can't read each other's trainer rows.
alter table public.campaign_world_positions add column if not exists name text not null default '';
alter table public.campaign_world_positions add column if not exists avatar text;

create or replace function companion.world_identity() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	select t.name, t.sheet ->> 'avatar' into new.name, new.avatar from public.campaign_trainers t where t.id = new.trainer_id;
	new.name := coalesce(new.name, '');
	return new;
end
$$;
create trigger world_identity before insert or update on public.campaign_world_positions
	for each row execute function companion.world_identity();
update public.campaign_world_positions set updated_at = updated_at;
