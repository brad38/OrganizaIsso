create function public.execute_mcp_activity_with_pdf(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pdf_url text;
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  select nullif(btrim(payload->>'link_material'), '')
    into v_pdf_url
  from public.mcp_pending_actions
  where id = p_id and user_id = auth.uid() and action_type = 'create_activity'
  for update;

  if not found or v_pdf_url is null then
    raise exception 'creation proposal with a material link not found for your account';
  end if;

  -- O executor existente verifica aprovação, validade, permissões e consumo.
  -- Esta transação reverte o cadastro também se o link violar a restrição da tabela.
  v_result := public.execute_mcp_pending_action(p_id);
  if (v_result->>'sucesso') is distinct from 'true' then
    return v_result;
  end if;

  update public.activities
  set pdf_url = v_pdf_url
  where id = (v_result->>'atividade_id')::uuid;

  if not found then
    raise exception 'created activity not found';
  end if;

  return v_result || jsonb_build_object('link_material', v_pdf_url);
end;
$$;

revoke all on function public.execute_mcp_activity_with_pdf(uuid) from public, anon, authenticated;
grant execute on function public.execute_mcp_activity_with_pdf(uuid) to authenticated;
