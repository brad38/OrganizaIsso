alter table public.topic_items add column choice_due_at timestamptz;

-- Backfill the six seminar options without changing existing claims.
update public.topic_items t
set activity_id = a.id
from public.activities a
where t.subject = 'Empreendedorismo' and t.item_type = 'Artigo'
  and t.title in ('Artigo 1','Artigo 2','Artigo 3','Artigo 4','Artigo 5','Artigo 6')
  and a.subject = t.subject and a.title = '2º Bi - Apresentação de Seminários'
  and t.activity_id is null;

update public.topic_items t
set choice_due_at = greatest(a.due_at, (select max(d) from unnest(a.additional_due_dates) d))
from public.activities a where a.id = t.activity_id;

-- Save a fallback deadline so removing a linked activity does not erase the deadline.
create function public.set_topic_choice_deadline()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.activity_id is not null then
    select greatest(a.due_at, (select max(d) from unnest(a.additional_due_dates) d))
      into new.choice_due_at from public.activities a where a.id = new.activity_id;
  end if;
  if new.choice_due_at is null then
    raise exception 'topic choice deadline required';
  end if;
  return new;
end;
$$;
revoke all on function public.set_topic_choice_deadline() from public, anon, authenticated;
create trigger set_topic_choice_deadline_before_write
before insert or update of activity_id, choice_due_at on public.topic_items
for each row execute function public.set_topic_choice_deadline();

-- Enforce at the database boundary for both the website and MCP.
create function public.enforce_topic_choice_deadline()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare v_deadline timestamptz;
begin
  select case when a.id is not null then greatest(a.due_at,
    (select max(d) from unnest(a.additional_due_dates) d)) else t.choice_due_at end
  into v_deadline from public.topic_items t
  left join public.activities a on a.id = t.activity_id where t.id = new.topic_id;
  if v_deadline is null or v_deadline <= clock_timestamp() then
    raise exception 'topic choice deadline expired or missing';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_topic_choice_deadline() from public, anon, authenticated;
create trigger enforce_topic_choice_deadline_before_insert
before insert on public.topic_claims for each row execute function public.enforce_topic_choice_deadline();

create or replace function public.execute_mcp_article_action(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_action public.mcp_pending_actions%rowtype;
  v_payload jsonb;
  v_operation text;
  v_topic public.topic_items%rowtype;
  v_values public.topic_items%rowtype;
  v_activity public.activities%rowtype;
  v_team public.topic_teams%rowtype;
  v_invite public.topic_team_members%rowtype;
  v_topic_id uuid;
  v_team_id uuid;
  v_colleague uuid;
  v_role text;
  v_members uuid[];
  v_snapshot jsonb;
begin
  if v_user is null or coalesce(auth.jwt()->>'is_anonymous', 'false') = 'true' then
    raise exception 'Entre com sua conta do Organiza Isso.';
  end if;

  select * into v_action
    from public.mcp_pending_actions
    where id = p_id and user_id = v_user
    for update;
  if not found then raise exception 'Proposta não encontrada nesta conta.'; end if;
  if v_action.consumed_at is not null then raise exception 'Proposta já executada.'; end if;
  if v_action.expires_at <= now() then raise exception 'A proposta expirou. Prepare uma nova.'; end if;
  if v_action.approved_at is null then raise exception 'Confirme o resumo da proposta antes de executar.'; end if;

  v_payload := v_action.payload;
  v_operation := v_payload->>'operacao';

  if v_action.action_type = 'manage_articles' then
    if v_operation is null or v_operation not in ('cadastrar','editar','excluir','escolher','remover','vincular','desvincular') then
      raise exception 'Operação de artigo inválida.';
    end if;

    select role into v_role from public.profiles where id = v_user;
    if v_operation in ('cadastrar','editar','excluir','vincular','desvincular')
      and coalesce(v_role, '') not in ('owner','admin','editor') then
      raise exception 'Sua conta não tem permissão para esta ação de artigos.';
    end if;

    if v_operation <> 'cadastrar' then
      select * into v_topic from public.topic_items
        where id = (v_payload->'current'->>'id')::uuid for update;
      if not found then raise exception 'Artigo ou tema não encontrado.'; end if;

      v_snapshot := jsonb_build_object('id',v_topic.id,'title',v_topic.title,'subject',v_topic.subject,
        'item_type',v_topic.item_type,'notes',v_topic.notes,'activity_id',v_topic.activity_id,
        'allow_multiple_teams',v_topic.allow_multiple_teams);
      if (v_payload->'current') ? 'choice_due_at' then
        v_snapshot := v_snapshot || jsonb_build_object('choice_due_at', v_topic.choice_due_at);
      end if;
      if v_snapshot is distinct from (v_payload->'current') then
        raise exception 'O artigo mudou depois do resumo. Consulte o mural e prepare uma nova proposta.';
      end if;
      v_topic_id := v_topic.id;
    end if;

    if v_operation in ('cadastrar','editar') then
      v_values := jsonb_populate_record(null::public.topic_items, v_payload->'values');
      if not (v_payload->'values' ? 'choice_due_at') then v_values.choice_due_at := v_topic.choice_due_at; end if;
      if nullif(btrim(v_values.title),'') is null or char_length(v_values.title) > 220
        or nullif(btrim(v_values.subject),'') is null or char_length(v_values.subject) > 180
        or v_values.item_type is null or v_values.item_type not in ('Artigo','Tema','Outro')
        or char_length(coalesce(v_values.notes,'')) > 1800
        or v_values.allow_multiple_teams is null then
        raise exception 'Revise título, disciplina, tipo, observações e regra de distribuição.';
      end if;
      if v_values.subject is distinct from v_topic.subject and not exists (
        select 1 from public.subjects where name = v_values.subject
      ) then raise exception 'Selecione uma disciplina cadastrada.'; end if;
      if v_values.activity_id is not null then
        select * into v_activity from public.activities where id = v_values.activity_id for share;
        if not found or v_activity.subject is distinct from v_values.subject
          or coalesce(v_activity.modality::text,'') not in ('Em dupla','Em grupo') then
          raise exception 'Selecione uma atividade em dupla ou grupo da mesma disciplina.';
        end if;
      end if;

      if v_operation = 'cadastrar' then
        insert into public.topic_items (title,subject,item_type,notes,allow_multiple_teams,activity_id,choice_due_at,created_by)
          values (v_values.title,v_values.subject,v_values.item_type,v_values.notes,
            v_values.allow_multiple_teams,v_values.activity_id,v_values.choice_due_at,v_user)
          returning id into v_topic_id;
      else
        if v_topic.allow_multiple_teams and not v_values.allow_multiple_teams and (
          select count(*) from public.topic_claims where topic_id = v_topic_id
        ) > 1 then raise exception 'Mais de uma equipe escolheu este artigo. Revise as escolhas primeiro.'; end if;
        update public.topic_items
          set title = v_values.title, subject = v_values.subject, item_type = v_values.item_type,
            notes = v_values.notes, allow_multiple_teams = v_values.allow_multiple_teams, activity_id = v_values.activity_id,
            choice_due_at = v_values.choice_due_at
          where id = v_topic_id;
      end if;
    elsif v_operation = 'excluir' then
      select coalesce(jsonb_agg(team_id order by team_id),'[]'::jsonb) into v_snapshot
        from public.topic_claims where topic_id = v_topic_id;
      if v_snapshot is distinct from v_payload->'equipes' then
        raise exception 'As escolhas mudaram depois do resumo. Prepare uma nova proposta.';
      end if;
      delete from public.topic_items where id = v_topic_id;
    elsif v_operation in ('escolher','remover') then
      v_team_id := (v_payload->>'equipe_id')::uuid;
      select * into v_team from public.topic_teams where id = v_team_id;
      if not found or v_team.name is distinct from v_payload->>'equipe' then
        raise exception 'A equipe mudou depois do resumo. Prepare uma nova proposta.';
      end if;
      if (v_operation = 'escolher' or coalesce(v_role,'') not in ('owner','admin','editor'))
        and not exists (
          select 1 from public.topic_team_members
            where team_id = v_team_id and user_id = v_user and status = 'accepted'
        ) then
        raise exception 'Você precisa ser integrante aceito dessa equipe.';
      end if;
      if v_operation = 'escolher' then
        perform public.claim_topic_item(v_topic_id,v_team_id);
        if not exists (select 1 from public.topic_claims where topic_id = v_topic_id and team_id = v_team_id) then
          raise exception 'Não foi possível registrar a escolha.';
        end if;
      else
        perform public.unclaim_topic_item(v_topic_id,v_team_id);
        if exists (select 1 from public.topic_claims where topic_id = v_topic_id and team_id = v_team_id) then
          raise exception 'Não foi possível remover a escolha.';
        end if;
      end if;
    else
      select * into v_activity from public.activities where id = (v_payload->>'atividade_id')::uuid for share;
      if not found or v_activity.title is distinct from v_payload->>'atividade'
        or v_activity.subject is distinct from v_topic.subject then
        raise exception 'A atividade vinculada mudou ou pertence a outra disciplina.';
      end if;
      if v_operation = 'vincular' then
        insert into public.activity_topic_links (activity_id,topic_id,created_by)
          values (v_activity.id,v_topic_id,v_user) on conflict (activity_id,topic_id) do nothing;
      else
        delete from public.activity_topic_links where activity_id = v_activity.id and topic_id = v_topic_id;
      end if;
    end if;
  elsif v_action.action_type = 'manage_article_teams' then
    if v_operation is null or v_operation not in ('cadastrar','editar','aceitar','recusar','cancelar') then
      raise exception 'Operação de equipe inválida.';
    end if;

    if v_operation <> 'cadastrar' then
      v_team_id := (v_payload->>'equipe_id')::uuid;
      select * into v_team from public.topic_teams where id = v_team_id for update;
      if not found then raise exception 'Equipe não encontrada.'; end if;
      if v_operation in ('editar','cancelar') and v_team.owner_id is distinct from v_user then
        raise exception 'Somente o responsável pode realizar esta ação para a equipe.';
      end if;
      if v_team.name is distinct from coalesce(v_payload->>'nome_anterior',v_payload->>'equipe') then
        raise exception 'A equipe mudou depois do resumo. Prepare uma nova proposta.';
      end if;
    end if;

    if v_operation in ('cadastrar','editar') then
      if nullif(btrim(v_payload->>'nome'),'') is null or char_length(v_payload->>'nome') > 100 then
        raise exception 'Informe um nome válido para a equipe.';
      end if;
      select coalesce(array_agg(distinct value::uuid),'{}'::uuid[]) into v_members
        from jsonb_array_elements_text(v_payload->'integrantes_ids');
      if v_user = any(v_members) or array_position(v_members,null::uuid) is not null then
        raise exception 'Lista de integrantes inválida.';
      end if;

      if v_operation = 'cadastrar' then
        v_team_id := public.create_topic_team(v_payload->>'nome',v_members);
        if v_team_id is null then raise exception 'Não foi possível cadastrar a equipe.'; end if;
      else
        perform 1 from public.topic_team_members where team_id = v_team_id and user_id <> v_user for update;
        select coalesce(jsonb_agg(jsonb_build_object('user_id',user_id,'status',status) order by user_id),'[]'::jsonb)
          into v_snapshot from public.topic_team_members where team_id = v_team_id and user_id <> v_user;
        if v_snapshot is distinct from v_payload->'integrantes_anteriores' then
          raise exception 'Os integrantes ou convites mudaram depois do resumo. Prepare uma nova proposta.';
        end if;
        perform public.update_topic_team(v_team_id,v_payload->>'nome',v_members);
      end if;
    else
      v_colleague := v_user;
      if v_operation = 'cancelar' then v_colleague := (v_payload->>'colega_id')::uuid; end if;

      select * into v_invite from public.topic_team_members
        where team_id = v_team_id and user_id = v_colleague and status = 'pending' for update;
      if not found or v_invite.created_at is distinct from (v_payload->>'criado_em')::timestamptz then
        raise exception 'O convite mudou depois do resumo. Consulte os convites novamente.';
      end if;
      if v_operation = 'cancelar' then
        if public.cancel_topic_team_invite(v_team_id,v_colleague) is distinct from true then
          raise exception 'Não foi possível cancelar o convite.';
        end if;
      else
        perform public.respond_topic_team_invite(v_team_id,v_operation = 'aceitar');
      end if;
    end if;
  else
    raise exception 'Tipo de proposta inválido para artigos e equipes.';
  end if;

  update public.mcp_pending_actions set consumed_at = now() where id = p_id;
  return jsonb_strip_nulls(jsonb_build_object('sucesso',true,'operacao',v_operation,
    'artigo_id',v_topic_id,'equipe_id',v_team_id,'atividade_id',v_activity.id));
end;
$function$;

revoke all on function public.execute_mcp_article_action(uuid) from public, anon, authenticated;
grant execute on function public.execute_mcp_article_action(uuid) to authenticated;

notify pgrst, 'reload schema';
