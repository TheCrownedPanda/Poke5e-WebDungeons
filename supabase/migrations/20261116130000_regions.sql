-- Overworld regions (owner request 2026-11-16): original top-down regions generated from a seed and edited by the DM.
-- tiles = width × height tile codes (see src/lib/campaign/region/region.ts); towns/routes (with encounter zones) in meta.
create table public.campaign_regions (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	name text not null check (length(name) between 1 and 80),
	seed text not null default '',
	size text not null default 'compact',
	width int not null check (width between 16 and 400),
	height int not null check (height between 16 and 400),
	tiles text not null,
	meta jsonb not null default '{}'::jsonb,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	check (length(tiles) = width * height)
);
create index on public.campaign_regions (campaign_id);
alter table public.campaign_regions enable row level security;
create policy "regions member read" on public.campaign_regions for select to authenticated using (companion.is_member(campaign_id));
create policy "regions dm write" on public.campaign_regions for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));
