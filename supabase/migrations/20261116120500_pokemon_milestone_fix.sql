-- Fix: least(20, NULL) is 20 in Postgres, so with no Pokémon cap set the switch unlocked Pokémon levels up to 20.
-- No pokemonMilestoneLevel = Pokémon level by EXP only.
create or replace function companion.pokemon_milestone_cap(_campaign uuid) returns int
language sql stable security definer set search_path = '' as $$
	select case when c.settings ->> 'trainerLeveling' = 'milestone' and coalesce((c.settings ->> 'milestoneUnlocked')::boolean, false)
		and (c.settings ->> 'pokemonMilestoneLevel') is not null
		then least(20, (c.settings ->> 'pokemonMilestoneLevel')::int) end
	from public.campaigns c where c.id = _campaign
$$;
