-- Deleting a player's account failed while the (spent) invite they signed up with still pointed at them.
-- A spent invite goes with the account that used it (clearing used_by instead would make the code usable again).
alter table public.campaign_invites drop constraint campaign_invites_used_by_fkey;
alter table public.campaign_invites add constraint campaign_invites_used_by_fkey
	foreign key (used_by) references auth.users (id) on delete cascade;
