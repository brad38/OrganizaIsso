alter table public.activities
  add column pdf_url text
  constraint activities_pdf_url_http
  check (pdf_url ~* '^https?://[^[:space:]/?#]+[^[:space:]]*$');

create function public.save_activity_with_pdf(
  p_activity_id uuid,
  p_title text,
  p_subject text,
  p_type text,
  p_modality text,
  p_due_at timestamptz,
  p_additional_due_dates timestamptz[],
  p_points numeric,
  p_description text,
  p_topic_ids uuid[],
  p_pdf_url text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_activity_id uuid;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  -- A rotina atual mantém as exigências de papel, prazos e vínculos de artigos.
  v_activity_id := public.save_activity_with_topic_links(
    p_activity_id, p_title, p_subject, p_type, p_modality, p_due_at,
    p_additional_due_dates, p_points, p_description, p_topic_ids
  );

  update public.activities
  set pdf_url = nullif(btrim(p_pdf_url), '')
  where id = v_activity_id;

  return v_activity_id;
end;
$$;

revoke all on function public.save_activity_with_pdf(
  uuid, text, text, text, text, timestamptz, timestamptz[], numeric, text, uuid[], text
) from public, anon, authenticated;

grant execute on function public.save_activity_with_pdf(
  uuid, text, text, text, text, timestamptz, timestamptz[], numeric, text, uuid[], text
) to authenticated;
