import { getActivityPdfUrl } from "../activity-pdf.js";
import { splitTopicNotes, supportsTopicPdf } from "../topic-pdf.js";
import { topicChoiceDeadline, topicChoiceClosed } from "../topic-deadline.js";

const topicFields = "id,title,subject,item_type,notes,allow_multiple_teams,activity_id,choice_due_at";
const topicTypes = ["Artigo", "Tema", "Outro"];
const property = (type, description, extra = {}) => ({ type, description, ...extra });
const idField = description => property("string", description, { format: "uuid" });
const topicId = idField("ID retornado por listar_artigos");
const teamId = idField("ID retornado por listar_equipes_artigos");
const operation = (description, values) => property("string", description, { enum: values });

function tool(name, title, description, properties, required = []) {
  return { name, title, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

export const articleTools = [
  tool("listar_disciplinas", "Listar disciplinas", "Lista as disciplinas cadastradas para selecionar ao publicar um artigo ou tema.", {}),
  tool("listar_artigos", "Listar artigos e temas", "Consulta artigos, temas, PDFs, equipes que escolheram, integrantes e vínculos com atividades. Use para localizar IDs antes de preparar ações. O filtro disponivel inclui opções compartilhadas mesmo quando já escolhidas.", {
    artigo_id: topicId,
    busca: property("string", "Título, disciplina, observações, equipe, integrante ou atividade"),
    disciplina: property("string", "Nome exato da disciplina"),
    estado: operation("Disponibilidade no mural", ["disponivel", "escolhido", "minha_equipe"]),
    limite: property("integer", "Resultados por página (padrão 20)", { minimum: 1, maximum: 50 }),
    deslocamento: property("integer", "Quantidade de resultados a pular", { minimum: 0 })
  }),
  tool("listar_equipes_artigos", "Listar equipes de artigos", "Mostra suas equipes aceitas e seus convites pendentes, com IDs e integrantes. Use para confirmar qual equipe vai escolher um artigo.", {}),
  tool("preparar_artigo", "Preparar cadastro, edição ou exclusão de artigo", "Verifique a permissão de cadastro antes de pedir os campos. Cadastro requer título e disciplina. Edição preserva campos omitidos. Exclusão remove também as escolhas e referências existentes. Mostre o resumo e peça confirmação explícita antes de chamar confirmar_acao.", {
    operacao: operation("Ação no mural", ["cadastrar", "editar", "excluir"]),
    artigo_id: topicId,
    titulo: property("string", "Título do artigo ou tema", { maxLength: 220 }),
    disciplina: property("string", "Nome exato retornado por listar_disciplinas"),
    tipo: operation("Tipo. No cadastro, o padrão é Artigo", topicTypes),
    regra: operation("Exclusivo permite uma equipe. Compartilhado permite várias. O padrão no cadastro é exclusivo.", ["exclusivo", "compartilhado"]),
    observacoes: property("string", "Observações. Use texto vazio para limpar; o link do PDF é preservado se omitido.", { maxLength: 1800 }),
    link_pdf: property("string", "Link HTTP(S) em linha própria para o botão PDF. Use texto vazio para remover."),
    prazo: property("string", "Prazo máximo ISO 8601 com fuso horário, obrigatório sem atividade vinculada. Se houver atividade, o prazo é herdado."),
    atividade_id: { type: ["string", "null"], description: "ID de atividade em dupla ou grupo da mesma disciplina. Envie null para remover o vínculo de distribuição." }
  }, ["operacao"]),
  tool("preparar_escolha_artigo", "Preparar escolha ou remoção de artigo", "Escolhe um artigo para uma equipe em que a conta é integrante aceita. Também prepara a remoção de escolha existente. Se houver mais de uma equipe possível, pergunte qual usar. Mostre artigo e equipe e peça confirmação explícita antes de chamar confirmar_acao.", {
    operacao: operation("Ação na escolha da equipe", ["escolher", "remover"]),
    artigo_id: topicId,
    equipe_id: teamId
  }, ["operacao", "artigo_id", "equipe_id"]),
  tool("preparar_vinculo_artigo", "Preparar vínculo de referência com atividade", "Adiciona ou remove o artigo da lista de materiais vinculados da atividade da mesma disciplina. A escolha da equipe é independente desse vínculo. Peça confirmação explícita após mostrar o resumo.", {
    operacao: operation("Ação no vínculo de referência", ["vincular", "desvincular"]),
    artigo_id: topicId,
    atividade_id: idField("ID retornado por listar_atividades")
  }, ["operacao", "artigo_id", "atividade_id"]),
  tool("preparar_equipe_artigos", "Preparar cadastro ou edição de equipe", "Cria equipe ou edita equipe da qual a conta é responsável. Novos integrantes recebem convite e precisam aceitar. Na edição, omita integrantes para manter a composição ou envie a lista completa desejada. Peça confirmação explícita após mostrar o resumo.", {
    operacao: operation("Ação na equipe", ["cadastrar", "editar"]),
    equipe_id: teamId,
    nome: property("string", "Nome da equipe", { maxLength: 100 }),
    integrantes_ids: property("array", "IDs dos colegas retornados por listar_pessoas, sem a própria conta", { items: idField("ID do colega"), uniqueItems: true })
  }, ["operacao"]),
  tool("preparar_convite_equipe_artigos", "Preparar resposta ou cancelamento de convite", "Aceita ou recusa um convite recebido, ou cancela o convite pendente de um colega se a conta for responsável pela equipe. Peça confirmação explícita após mostrar o resumo.", {
    operacao: operation("Ação no convite", ["aceitar", "recusar", "cancelar"]),
    equipe_id: teamId,
    colega_id: idField("Obrigatório para cancelar. Use o ID do convidado da equipe.")
  }, ["operacao", "equipe_id"])
];

const normalize = value => String(value ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR").trim();
const byId = (db, table, fields, id) => read(db.from(table).select(fields).eq("id", id).maybeSingle());

async function read(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

async function allRows(query) {
  const rows = [];
  const size = 200;
  for (let start = 0; ; start += size) {
    const page = await read(query().range(start, start + size - 1));
    rows.push(...page);
    if (page.length < size) return rows;
  }
}

function groupBy(rows, field) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[field])) groups.set(row[field], []);
    groups.get(row[field]).push(row);
  }
  return groups;
}

function updateNotes(notes, args) {
  const current = splitTopicNotes(notes);
  const supplied = args.observacoes === undefined ? null : splitTopicNotes(args.observacoes);
  const observations = supplied?.observations ?? current.observations;
  let pdf = current.pdfUrl ?? supplied?.pdfUrl;
  if (args.link_pdf !== undefined) {
    if (typeof args.link_pdf !== "string") throw new Error("Informe um link HTTP ou HTTPS para o PDF.");
    const value = args.link_pdf.trim();
    pdf = getActivityPdfUrl(value);
    if (value && (!pdf || /\s/.test(value))) throw new Error("Informe um link HTTP ou HTTPS válido para o PDF.");
  }
  // A primeira URL em linha própria identifica o PDF em observações antigas.
  const lines = pdf && splitTopicNotes(observations).pdfUrl ? [pdf, observations] : [observations, pdf];
  return lines.filter(Boolean).join("\n") || null;
}

async function listArticles(db, userId, args, checkId) {
  if (args.artigo_id !== undefined) checkId(args.artigo_id, "Artigo");
  const [topics, claims, teams, members, people, activities, references] = await Promise.all([
    allRows(() => {
      let query = db.from("topic_items").select(topicFields).order("created_at").order("id");
      if (args.artigo_id) query = query.eq("id", args.artigo_id);
      if (args.disciplina) query = query.eq("subject", args.disciplina);
      return query;
    }),
    allRows(() => db.from("topic_claims").select("topic_id,team_id").order("topic_id").order("team_id")),
    allRows(() => db.from("topic_teams").select("id,name").order("id")),
    allRows(() => db.from("topic_team_members").select("team_id,user_id").eq("status", "accepted").order("team_id").order("user_id")),
    allRows(() => db.from("user_directory").select("user_id,display_name").order("user_id")),
    allRows(() => db.from("activities").select("id,title,due_at,additional_due_dates").order("id")),
    allRows(() => db.from("activity_topic_links").select("activity_id,topic_id").order("activity_id").order("topic_id"))
  ]);
  const topicsClaims = groupBy(claims, "topic_id");
  const teamMembers = groupBy(members, "team_id");
  const topicReferences = groupBy(references, "topic_id");
  const names = new Map(people.map(person => [person.user_id, person.display_name]));
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const activitiesById = new Map(activities.map(activity => [activity.id, activity]));
  const search = normalize(args.busca);
  const matching = [];
  for (const topic of topics) {
    const choices = (topicsClaims.get(topic.id) ?? []).map(({ team_id }) => {
      const ids = (teamMembers.get(team_id) ?? []).map(row => row.user_id);
      return {
        equipe_id: team_id, equipe: teamNames.get(team_id) ?? null,
        integrantes: ids.map(id => names.get(id)).filter(Boolean),
        minha_equipe: ids.includes(userId)
      };
    });
    const linked = activitiesById.get(topic.activity_id);
    const deadline = topicChoiceDeadline(topic, linked);
    const closed = topicChoiceClosed(topic, linked);
    const available = !closed && (topic.allow_multiple_teams || !choices.length);
    if ((args.estado === "disponivel" && !available)
      || (args.estado === "escolhido" && !choices.length)
      || (args.estado === "minha_equipe" && !choices.some(choice => choice.minha_equipe))) continue;
    const content = [topic.title, topic.subject, topic.item_type, topic.notes, linked?.title,
      ...choices.flatMap(choice => [choice.equipe, ...choice.integrantes])].join(" ");
    if (search && !normalize(content).includes(search)) continue;
    const material = supportsTopicPdf(topic.item_type) ? splitTopicNotes(topic.notes) : null;
    matching.push({
      artigo_id: topic.id, titulo: topic.title, disciplina: topic.subject, tipo: topic.item_type ?? "Artigo",
      observacoes: material?.pdfUrl ? material.observations || null : topic.notes,
      link_pdf: material?.pdfUrl ?? null, regra: topic.allow_multiple_teams ? "compartilhado" : "exclusivo",
      disponivel: available, prazo: deadline, prazo_encerrado: closed, atividade_de_distribuicao: linked ?? null, escolhas: choices,
      referencias_em_atividades: (topicReferences.get(topic.id) ?? []).map(row => activitiesById.get(row.activity_id)).filter(Boolean)
    });
  }
  const offset = Number.isInteger(args.deslocamento) ? Math.max(0, args.deslocamento) : 0;
  const limit = Number.isInteger(args.limite) ? Math.max(1, Math.min(50, args.limite)) : 20;
  const end = offset + limit;
  return { artigos: matching.slice(offset, end), total: matching.length, proximo_deslocamento: end < matching.length ? end : null };
}

async function listTeams(db, userId) {
  const [owned, membership] = await Promise.all([
    read(db.from("topic_teams").select("id,name,owner_id").eq("owner_id", userId).order("name")),
    read(db.from("topic_team_members").select("team_id,status").eq("user_id", userId).in("status", ["accepted", "pending"]))
  ]);
  if (!owned.length && !membership.length) return [];
  const statuses = new Map(membership.map(row => [row.team_id, row.status]));
  const teamIds = [...new Set([...owned.map(team => team.id), ...statuses.keys()])];
  const [teams, members] = await Promise.all([
    read(db.from("topic_teams").select("id,name,owner_id").in("id", teamIds).order("name").order("id")),
    read(db.from("topic_team_members").select("team_id,user_id,status").in("team_id", teamIds))
  ]);
  const peopleIds = [...new Set(members.map(row => row.user_id))];
  const people = peopleIds.length ? await read(db.from("user_directory").select("user_id,display_name").in("user_id", peopleIds)) : [];
  const names = new Map(people.map(person => [person.user_id, person.display_name]));
  const grouped = groupBy(members, "team_id");
  return teams.map(team => ({
    equipe_id: team.id, equipe: team.name, responsavel: team.owner_id === userId,
    minha_situacao: statuses.get(team.id) ?? null,
    integrantes: (grouped.get(team.id) ?? [])
      .filter(member => member.status === "accepted" || team.owner_id === userId)
      .map(member => ({ colega_id: member.user_id, nome: names.get(member.user_id) ?? null, situacao: member.status }))
  }));
}

export function createArticleHandlers({ checkId, clampText, prepare, getCadastroPermission }) {
  const staff = async (db, id) => {
    const permission = await getCadastroPermission(db, id);
    return permission.pode_cadastrar ? null : {
      estado: "SEM_PERMISSAO", papel: permission.papel,
      mensagem: "Apenas proprietário, administrador e editor podem publicar, alterar, excluir ou vincular artigos."
    };
  };

  async function requireArticle(db, articleId) {
    checkId(articleId, "Artigo");
    const topic = await byId(db, "topic_items", topicFields, articleId);
    if (!topic) throw new Error("Artigo ou tema não encontrado.");
    return topic;
  }

  async function requireTeam(db, id) {
    checkId(id, "Equipe");
    const team = await byId(db, "topic_teams", "id,name,owner_id", id);
    if (!team) throw new Error("Equipe não encontrada.");
    return team;
  }

  async function activityForSubject(db, id, subject, needsTeam) {
    checkId(id, "Atividade");
    const activity = await byId(db, "activities", "id,title,subject,modality,due_at,additional_due_dates", id);
    if (!activity || activity.subject !== subject || (needsTeam && !["Em dupla", "Em grupo"].includes(activity.modality))) {
      throw new Error(needsTeam ? "Selecione uma atividade em dupla ou grupo da mesma disciplina." : "Selecione uma atividade da mesma disciplina.");
    }
    return activity;
  }

  async function prepareArticle(args, db, id) {
    const denied = await staff(db, id);
    if (denied) return denied;
    const { operacao } = args;
    if (!["cadastrar", "editar", "excluir"].includes(operacao)) throw new Error("Operação de artigo inválida.");
    const current = operacao === "cadastrar" ? null : await requireArticle(db, args.artigo_id);
    if (operacao === "excluir") {
      const choices = await read(db.from("topic_claims").select("team_id").eq("topic_id", current.id).order("team_id"));
      return prepare(db, id, "manage_articles", { operacao, current, equipes: choices.map(row => row.team_id) }, {
        acao: "Excluir artigo ou tema", titulo: current.title, disciplina: current.subject, artigo_id: current.id,
        quantidade_escolhas: choices.length, aviso: "As escolhas das equipes e os vínculos de referência também serão removidos."
      });
    }

    const title = args.titulo === undefined ? current?.title : clampText(args.titulo, 220, "Título");
    const subject = args.disciplina === undefined ? current?.subject : clampText(args.disciplina, 180, "Disciplina");
    if (!title || !subject) throw new Error("Informe título e disciplina.");
    if (subject !== current?.subject) {
      const subjects = await read(db.from("subjects").select("name").eq("name", subject).limit(1));
      if (!subjects.length) throw new Error("Selecione uma disciplina cadastrada com listar_disciplinas.");
    }
    const type = args.tipo ?? current?.item_type ?? "Artigo";
    if (!topicTypes.includes(type)) throw new Error("Selecione o tipo Artigo, Tema ou Outro.");
    if (args.regra !== undefined && !["exclusivo", "compartilhado"].includes(args.regra)) throw new Error("Regra de distribuição inválida.");
    const multiple = args.regra === undefined ? current?.allow_multiple_teams ?? false : args.regra === "compartilhado";
    const activityId = args.atividade_id === undefined ? current?.activity_id ?? null : args.atividade_id;
    const activity = activityId === null ? null : await activityForSubject(db, activityId, subject, true);
    if (args.observacoes !== undefined && typeof args.observacoes !== "string") throw new Error("Informe as observações como texto.");
    const changedNotes = args.observacoes !== undefined || args.link_pdf !== undefined;
    const notes = changedNotes
      ? clampText(updateNotes(current?.notes, args), 1800, "Observações e link") || null
      : current?.notes ?? null;
    let choiceDue = current?.choice_due_at ?? null;
    if (activity) {
      choiceDue = topicChoiceDeadline({ activity_id: activityId }, activity);
    } else if (args.prazo !== undefined) {
      if (typeof args.prazo !== "string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(args.prazo) || !Number.isFinite(Date.parse(args.prazo))) {
        throw new Error("Informe um prazo ISO 8601 com fuso horário.");
      }
      choiceDue = new Date(args.prazo).toISOString();
    }
    if (!choiceDue) throw new Error("Informe o prazo máximo ou vincule uma atividade.");
    const values = { title, subject, item_type: type, notes, allow_multiple_teams: multiple, activity_id: activityId, choice_due_at: choiceDue };
    if (current && Object.keys(values).every(key => current[key] === values[key])) return { estado: "SEM_ALTERACOES" };
    const material = supportsTopicPdf(type) ? splitTopicNotes(notes) : null;
    return prepare(db, id, "manage_articles", { operacao, current, values }, {
      acao: current ? "Editar artigo ou tema" : "Publicar artigo ou tema", artigo_id: current?.id,
      titulo: title, disciplina: subject, tipo: type,
      observacoes: material ? material.observations || null : notes, link_pdf: material?.pdfUrl ?? null,
      prazo: choiceDue, regra: multiple ? "compartilhado" : "exclusivo", atividade_vinculada: activity ? { id: activity.id, titulo: activity.title } : null
    });
  }

  async function prepareChoice(args, db, id) {
    const { operacao } = args;
    if (!["escolher", "remover"].includes(operacao)) throw new Error("Operação de escolha inválida.");
    const [topic, team] = await Promise.all([requireArticle(db, args.artigo_id), requireTeam(db, args.equipe_id)]);
    const [member, claims] = await Promise.all([
      read(db.from("topic_team_members").select("status").eq("team_id", team.id).eq("user_id", id).maybeSingle()),
      read(db.from("topic_claims").select("team_id").eq("topic_id", topic.id))
    ]);
    if (member?.status !== "accepted" && (operacao === "escolher" || await staff(db, id))) throw new Error("Você precisa ser integrante aceito dessa equipe.");
    const chosenByTeam = claims.some(claim => claim.team_id === team.id);
    if (chosenByTeam === (operacao === "escolher")) return { estado: "SEM_ALTERACOES", mensagem: chosenByTeam ? "A equipe já escolheu este artigo ou tema." : "A equipe não escolheu este artigo ou tema." };
    if (operacao === "escolher") {
      const linked = topic.activity_id ? await activityForSubject(db, topic.activity_id, topic.subject, true) : null;
      if (topicChoiceClosed(topic, linked)) throw new Error("O prazo para escolher este artigo ou tema foi encerrado.");
    }
    if (operacao === "escolher" && !topic.allow_multiple_teams && claims.length) throw new Error("Este artigo exclusivo já foi escolhido por outra equipe.");
    return prepare(db, id, "manage_articles", { operacao, current: topic, equipe_id: team.id, equipe: team.name }, {
      acao: operacao === "escolher" ? "Escolher artigo para a equipe" : "Remover escolha da equipe",
      artigo_id: topic.id, titulo: topic.title, disciplina: topic.subject, equipe_id: team.id, equipe: team.name
    });
  }

  async function prepareReference(args, db, id) {
    const denied = await staff(db, id);
    if (denied) return denied;
    const { operacao } = args;
    if (!["vincular", "desvincular"].includes(operacao)) throw new Error("Operação de vínculo inválida.");
    const topic = await requireArticle(db, args.artigo_id);
    const activity = await activityForSubject(db, args.atividade_id, topic.subject, false);
    const link = await read(db.from("activity_topic_links").select("topic_id").eq("topic_id", topic.id).eq("activity_id", activity.id).maybeSingle());
    if (Boolean(link) === (operacao === "vincular")) return { estado: "SEM_ALTERACOES" };
    return prepare(db, id, "manage_articles", { operacao, current: topic, atividade_id: activity.id, atividade: activity.title }, {
      acao: operacao === "vincular" ? "Vincular artigo como referência" : "Remover referência ao artigo",
      artigo_id: topic.id, titulo: topic.title, atividade_id: activity.id, atividade: activity.title
    });
  }

  async function prepareTeam(args, db, id) {
    if (!["cadastrar", "editar"].includes(args.operacao)) throw new Error("Operação de equipe inválida.");
    const team = args.operacao === "editar" ? await requireTeam(db, args.equipe_id) : null;
    if (team && team.owner_id !== id) throw new Error("Somente o responsável pode editar a equipe.");
    const members = team ? await read(db.from("topic_team_members").select("user_id,status").eq("team_id", team.id).neq("user_id", id).order("user_id")) : [];
    if (args.integrantes_ids !== undefined && !Array.isArray(args.integrantes_ids)) throw new Error("Informe uma lista de integrantes.");
    const ids = [...new Set(args.integrantes_ids ?? members.map(row => row.user_id))];
    for (const colleague of ids) checkId(colleague, "Integrante");
    if (ids.includes(id)) throw new Error("A conta responsável entra na equipe automaticamente.");
    const everyone = [...new Set([...ids, ...members.map(row => row.user_id)])];
    const people = everyone.length ? await read(db.from("user_directory").select("user_id,display_name").in("user_id", everyone)) : [];
    const names = new Map(people.map(person => [person.user_id, person.display_name]));
    if (ids.some(colleague => !names.has(colleague) && !members.some(row => row.user_id === colleague))) throw new Error("Um dos colegas selecionados não está cadastrado.");
    const name = args.nome === undefined ? team?.name : clampText(args.nome, 100, "Nome da equipe");
    if (!name) throw new Error("Informe o nome da equipe.");
    const before = new Set(members.map(row => row.user_id));
    const invited = ids.filter(colleague => !before.has(colleague));
    const removed = members.filter(row => !ids.includes(row.user_id)).map(row => row.user_id);
    if (team?.name === name && !invited.length && !removed.length) return { estado: "SEM_ALTERACOES" };
    const person = colleague => ({ colega_id: colleague, nome: names.get(colleague) ?? null });
    return prepare(db, id, "manage_article_teams", {
      operacao: team ? "editar" : "cadastrar", equipe_id: team?.id, nome_anterior: team?.name,
      nome: name, integrantes_anteriores: members, integrantes_ids: ids
    }, {
      acao: team ? "Editar equipe" : "Cadastrar equipe", equipe_id: team?.id, equipe: name,
      equipe_anterior: team?.name, convites_a_enviar: invited.map(person), integrantes_a_remover: removed.map(person)
    });
  }

  async function prepareInvite(args, db, id) {
    const { operacao } = args;
    if (!["aceitar", "recusar", "cancelar"].includes(operacao)) throw new Error("Operação de convite inválida.");
    const team = await requireTeam(db, args.equipe_id);
    const colleague = operacao === "cancelar" ? args.colega_id : id;
    checkId(colleague, "Convidado");
    if (operacao === "cancelar" && team.owner_id !== id) throw new Error("Somente o responsável pode cancelar o convite.");
    const invite = await read(db.from("topic_team_members").select("created_at,invited_by").eq("team_id", team.id).eq("user_id", colleague).eq("status", "pending").maybeSingle());
    if (!invite) throw new Error("Convite pendente não encontrado.");
    const personId = operacao === "cancelar" ? colleague : invite.invited_by;
    const person = personId ? await read(db.from("user_directory").select("display_name").eq("user_id", personId).maybeSingle()) : null;
    return prepare(db, id, "manage_article_teams", {
      operacao, equipe_id: team.id, equipe: team.name, colega_id: colleague, criado_em: invite.created_at
    }, {
      acao: { aceitar: "Aceitar convite", recusar: "Recusar convite", cancelar: "Cancelar convite" }[operacao],
      equipe_id: team.id, equipe: team.name, colega_id: personId, colega: person?.display_name ?? null
    });
  }

  return {
    listar_disciplinas: (_, db) => allRows(() => db.from("subjects").select("id,name").order("name").order("id")),
    listar_artigos: (args, db, id) => listArticles(db, id, args, checkId),
    listar_equipes_artigos: (_, db, id) => listTeams(db, id),
    preparar_artigo: prepareArticle,
    preparar_escolha_artigo: prepareChoice,
    preparar_vinculo_artigo: prepareReference,
    preparar_equipe_artigos: prepareTeam,
    preparar_convite_equipe_artigos: prepareInvite
  };
}
