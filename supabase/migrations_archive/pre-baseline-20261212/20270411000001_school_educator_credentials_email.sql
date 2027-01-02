-- Add credential delivery tracking to school_educators, mirroring the
-- college_lecturers pattern introduced in 20261007120000.
-- Credentials are held only in request memory and sent to the account email.
-- Remove legacy temporary_password values stored in metadata.
begin;

alter table public.school_educators
  add column if not exists credentials_email_status text not null default 'not_sent'
    check (credentials_email_status in ('not_sent', 'sending', 'sent', 'failed')),
  add column if not exists credentials_email_attempted_at timestamptz;

-- Strip any temporary_password already persisted in metadata.
update public.school_educators
set metadata = metadata - 'temporary_password'
where metadata ? 'temporary_password';

-- Trigger: prevent future writes of temporary_password into metadata.
create or replace function public.strip_school_educator_plaintext_credentials()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.metadata := new.metadata - 'temporary_password';
  return new;
end;
$$;
revoke all on function public.strip_school_educator_plaintext_credentials() from public;
drop trigger if exists strip_school_educator_plaintext_credentials on public.school_educators;
create trigger strip_school_educator_plaintext_credentials
before insert or update on public.school_educators
for each row execute function public.strip_school_educator_plaintext_credentials();

commit;
