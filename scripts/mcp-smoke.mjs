import assert from "node:assert/strict";
import handler, { validateCreation, prepareCompletion, prepareActivityEdit, resolveToolName, getCadastroPermission, run } from "../api/mcp.js";
import metadata from "../api/mcp/oauth-protected-resource.js";
import { splitTopicNotes, supportsTopicPdf } from "../topic-pdf.js";

function invoke(fn, method, body, headers = {}) {
  const res = {
    statusCode: 200, headers: {}, data: null,
    setHeader(k,v) { this.headers[k]=v; return this; },
    status(c) { this.statusCode=c; return this; },
    json(v) { this.data=v; return this; },
    end() { return this; }
  };
  return Promise.resolve(fn({ method, body, headers }, res)).then(() => res);
}

const base = { jsonrpc: "2.0", id: 1 };
const init = await invoke(handler, "POST", {...base,method:"initialize",params:{}});
assert.equal(init.statusCode, 200);
assert.equal(init.data.result.serverInfo.version, "0.8.1");
const tools = await invoke(handler, "POST", {...base,method:"tools/list"});
assert.equal(tools.statusCode, 200);
assert.equal(tools.data.result.tools.length, 17);
for (const name of ["listar_disciplinas", "listar_artigos", "listar_equipes_artigos", "preparar_artigo",
  "preparar_escolha_artigo", "preparar_vinculo_artigo", "preparar_equipe_artigos", "preparar_convite_equipe_artigos"]) {
  assert.ok(tools.data.result.tools.some(tool => tool.name === name), name);
}
assert.deepEqual(tools.data.result.tools.find(x=>x.name==="confirmar_acao").inputSchema.required,["proposta_id","confirmado_na_conversa"]);
assert.equal(tools.data.result.tools.find(t=>t.name==="preparar_edicao").inputSchema.required[0],"atividade_id");
assert.equal(tools.data.result.tools.find(t=>t.name==="verificar_permissao_cadastro").annotations.readOnlyHint,true);
const createTool = tools.data.result.tools.find(tool => tool.name === "preparar_atividade");
assert.equal(createTool.inputSchema.properties.link_material.type, "string");
assert.ok(!createTool.inputSchema.required.includes("link_material"));
assert.equal(resolveToolName("criar_atividade"), "preparar_atividade");
assert.equal(resolveToolName("concluir_atividade"), "preparar_conclusao");
assert.equal(resolveToolName("confirmar_acao"), "confirmar_acao");
const oldCreate = {...base, method:"tools/call", params:{
  name:"criar_atividade",
  arguments:{
    titulo:"Teste legado", disciplina:"Redes",tipo:"Trabalho",
    modalidade:"Em grupo",prazo:"2026-11-30T23:59:00-03:00",
    confirmado:true
  }
}};
const legacyAuthChallenge = await invoke(handler,"POST",oldCreate);
assert.equal(legacyAuthChallenge.statusCode,200);
assert.equal(legacyAuthChallenge.data.result.isError,true);
assert.match(legacyAuthChallenge.headers["WWW-Authenticate"],/resource_metadata/);
const oldCompletion = await invoke(handler,"POST",{
  ...base, method:"tools/call", params:{
    name:"concluir_atividade",arguments:{atividade_id:"22222222-2222-4222-8222-222222222222",confirmado:true}
  }
});
assert.equal(oldCompletion.statusCode,200);
assert.equal(oldCompletion.data.result.isError,true);
assert.match(oldCompletion.headers["WWW-Authenticate"],/resource_metadata/);
assert.equal(tools.data.result.tools.find(t=>t.name==="confirmar_acao").annotations.readOnlyHint,false);
assert.equal(tools.data.result.tools.find(t=>t.name==="criar_atividade"),undefined);
assert.ok(tools.data.result.tools.every(t => t.securitySchemes?.[0]?.type === "oauth2"));
const request = {...base, method:"tools/call",params:{name:"confirmar_acao",arguments:{proposta_id:"fake"}}};
const missing = await invoke(handler,"POST",request);
assert.equal(missing.data.result.isError,true);
assert.match(missing.headers["WWW-Authenticate"],/resource_metadata/);
const invalid = await invoke(handler,"POST",request,{authorization:"Bearer invalid"});
assert.equal(invalid.data.result.isError,true);
assert.equal((await invoke(metadata,"GET")).statusCode,200);

const profileDb = role => ({
 from(table) {
  assert.equal(table, "profiles");
  return { select: () => ({ eq: () => ({
   maybeSingle: async () => ({ data: role === null ? null : { role }, error: null })
  }) }) };
 }
});
for (const role of ["owner", "admin", "editor", "student", "viewer", null]) {
 const allowed = ["owner", "admin", "editor"].includes(role);
 const permission = await getCadastroPermission(profileDb(role), "user-1");
 assert.equal(permission.pode_cadastrar, allowed, "role: " + role);
 if (!allowed) {
  // Mesmo sem um título ou prazo, a falta de permissão deve ser detectada PRIMEIRO.
  const denied = await validateCreation({}, profileDb(role), "user-1");
  assert.equal(denied.estado, "SEM_PERMISSAO");
  assert.equal(denied.pode_cadastrar, false);
 }
}
await assert.rejects(
  () => validateCreation({ titulo:"Tarefa", disciplina:"Redes", tipo:"Trabalho", modalidade:"Em dupla" }, profileDb("editor"), "user-1"),
  /Informe data e horário/
);
await assert.rejects(
  () => getCadastroPermission({ from:()=>({ select:()=>({eq:()=>({maybeSingle:async()=>({data:null,error:new Error("blocked")})})}) }) }, "user-1"),
  /blocked/
);

const id="11111111-1111-4111-8111-111111111111";
const activity="22222222-2222-4222-8222-222222222222";
const materialLink = "https://drive.google.com/file/d/material-de-exemplo/view";
const creation = {
  titulo: "Guia de estudos",
  disciplina: "Redes",
  tipo: "Trabalho",
  modalidade: "Individual",
  prazo: "2099-02-01T19:00:00-03:00"
};
let draft;
const creationDb = {
  from(table) {
    if (table === "profiles") return profileDb("editor").from(table);
    assert.equal(table, "mcp_pending_actions");
    return {
      insert(row) {
        draft = row;
        return { select: () => ({ single: async () => ({ data: { id: activity }, error: null }) }) };
      }
    };
  }
};
await assert.rejects(
  () => validateCreation({ ...creation, link_material: "javascript:alert(1)" }, creationDb, id),
  /link HTTP ou HTTPS/
);
assert.equal(draft, undefined);
await validateCreation(creation, creationDb, id);
assert.ok(!Object.hasOwn(draft.payload, "link_material"));
const withMaterial = await validateCreation({ ...creation, link_material: ` ${materialLink} ` }, creationDb, id);
assert.equal(draft.payload.link_material, materialLink);
assert.equal(withMaterial.resumo.link_material, materialLink);

let staged=null;
const db={
 from(table) {
  if(table==="activities") return { select:()=>({eq:()=>({
   single:async()=>({data:{id:activity,title:"Trabalho de Redes",subject:"Redes",modality:"Em dupla"},error:null})
  })})};
  if(table==="user_directory") return {select:()=>({limit:async()=>({data:[],error:null})})};
  if(table==="mcp_pending_actions")return {insert(row){staged=row;return {select:()=>({
   single:async()=>({data:{id:"33333333-3333-4333-8333-333333333333",expires_at:"2099-01-01T00:00:00Z"},error:null})
  })}}};
  throw new Error("unexpected table "+table);
 }
};
const initial={atividade_id:activity,nomes_colegas:["Fernanda Sem Conta"]};
const one=await prepareCompletion(initial,db,id);
assert.equal(one.estado,"AGUARDANDO_DECISAO_SOBRE_NOMES");
assert.equal(staged,null);
const two=await prepareCompletion({...initial,incluir_nomes_na_descricao:true},db,id);
assert.equal(two.estado,"AGUARDANDO_DECISAO_SOBRE_CONCLUSAO_PESSOAL");
assert.equal(staged,null);
const three=await prepareCompletion({...initial,incluir_nomes_na_descricao:true,conclusao_apenas_minha:true},db,id);
assert.equal(three.estado,"AGUARDANDO_CONFIRMACAO_NO_CHAT");
assert.equal(staged.payload.modo,"personal_only");
assert.match(staged.payload.descricao_personalizada,/Fernanda Sem Conta/);
assert.equal(staged.user_id,id);
assert.equal(staged.action_type,"complete_activity");
const originalActivity = {
 id:activity, title:"Título muito comprido", description:null,
 subject:"Tópicos Avançados", type:"Trabalho", modality:"Em grupo",
 due_at:"2026-10-31T02:59:00Z", points:2
};
let editPending=null;
const editDb = {
 from(table) {
  if(table==="profiles") return profileDb("editor").from("profiles");
  if(table==="activities") return {select:()=>({eq:()=>({
   maybeSingle:async()=>({data:originalActivity,error:null})
  })})};
  if(table==="mcp_pending_actions") return {insert(row) {
   editPending=row;
   return {select:()=>({single:async()=>({
    data:{id:"33333333-3333-4333-8333-333333333333",expires_at:"2099-01-01T00:00:00Z"},error:null
   })})};
  }};
  throw new Error("Unexpected table "+table);
 }
};
const update = await prepareActivityEdit({
 atividade_id:activity,novo_titulo:"TSP das 27 Capitais com AG (DEAP)",
 nova_descricao:"Completar TODOs no Colab."
},editDb,id);
assert.equal(update.estado,"AGUARDANDO_CONFIRMACAO_NO_CHAT");
assert.equal(editPending.action_type,"edit_activity");
assert.equal(editPending.payload.atividade_id,activity);
assert.equal(editPending.payload.titulo_anterior,originalActivity.title);
assert.equal(editPending.payload.novo_titulo,"TSP das 27 Capitais com AG (DEAP)");
assert.equal(editPending.payload.nova_descricao,"Completar TODOs no Colab.");
assert.equal(editPending.payload.descricao_anterior,null);
assert.equal(editPending.summary.acao,"Editar atividade existente");
const noChange=await prepareActivityEdit({atividade_id:activity,novo_titulo:originalActivity.title},editDb,id);
assert.equal(noChange.estado,"SEM_ALTERACOES");
const editBlocked=await prepareActivityEdit({atividade_id:activity,novo_titulo:"Outro"},profileDb("student"),id);
assert.equal(editBlocked.estado,"SEM_PERMISSAO");
await assert.rejects(()=>prepareActivityEdit({atividade_id:activity,novo_titulo:"   "},editDb,id),/título não pode ficar vazio/);
const confirmationId="33333333-3333-4333-8333-333333333333";
function proposalDb(actionType="create_activity",approved=false,expiry="2099-01-01T00:00:00Z",payload={}) {
 const calls=[];
 const db={
  from(table){
   assert.equal(table,"mcp_pending_actions");
   return {select:()=>({eq:()=>({eq:()=>({
    maybeSingle:async()=>({data:{
     id:confirmationId,action_type:actionType,expires_at:expiry,
     approved_at:approved?"2026-10-30T00:00:00Z":null,consumed_at:null,payload
    },error:null})
   })})})};
  },
  rpc: async(name,params)=>{
   calls.push({name,params});
   return {data:name==="approve_mcp_pending_action" ? true : {sucesso:true,tipo:actionType},error:null};
  }
 };
 return {db,calls};
}
for(const actionType of ["create_activity","edit_activity","complete_activity"]){
 const {db:check,calls}=proposalDb(actionType);
 const pending=await run("confirmar_acao",{proposta_id:confirmationId,confirmado_na_conversa:false},check,{id});
 assert.equal(pending.estado,"AGUARDANDO_CONFIRMACAO_NO_CHAT");
 assert.equal(calls.length,0,"must never write without chat confirmation");
 const result=await run("confirmar_acao",{proposta_id:confirmationId,confirmado_na_conversa:true},check,{id});
 assert.equal(result.sucesso,true);
 assert.deepEqual(calls.map(x=>x.name),["approve_mcp_pending_action",
  actionType==="edit_activity"?"execute_mcp_edit_action":"execute_mcp_pending_action"]);
}
const {db:already,calls:alreadyCalls}=proposalDb("edit_activity",true);
assert.equal((await run("confirmar_acao",{proposta_id:confirmationId,confirmado_na_conversa:true},already,{id})).sucesso,true);
assert.deepEqual(alreadyCalls.map(x=>x.name),["execute_mcp_edit_action"]);
const { db: materialDb, calls: materialCalls } = proposalDb("create_activity", false, "2099-01-01T00:00:00Z", {
  link_material: materialLink
});
await run("confirmar_acao", { proposta_id: confirmationId, confirmado_na_conversa: false }, materialDb, { id });
assert.equal(materialCalls.length, 0);
await run("confirmar_acao", { proposta_id: confirmationId, confirmado_na_conversa: true }, materialDb, { id });
assert.deepEqual(materialCalls.map(call => call.name), ["approve_mcp_pending_action", "execute_mcp_activity_with_pdf"]);
for (const actionType of ["manage_articles", "manage_article_teams"]) {
 const { db: articleDb, calls: articleCalls } = proposalDb(actionType);
 await run("confirmar_acao", { proposta_id: confirmationId, confirmado_na_conversa: false }, articleDb, { id });
 assert.equal(articleCalls.length, 0);
 await run("confirmar_acao", { proposta_id: confirmationId, confirmado_na_conversa: true }, articleDb, { id });
 assert.deepEqual(articleCalls.map(call => call.name), ["approve_mcp_pending_action", "execute_mcp_article_action"]);
}
const topicPdf = "https://drive.google.com/file/d/example-public-id/view?usp=drivesdk";
const replacementPdf = "https://example.test/material.pdf";
const observations = "Anotações com referência https://example.test/programa.";
let topic;
let articleDraft;
const articleDb = {
 from(table) {
  if (table === "profiles") return profileDb("editor").from(table);
  if (table === "subjects") return { select: () => ({ eq: () => ({
   limit: async () => ({ data: [{ name: "Redes" }], error: null })
  }) }) };
  if (table === "mcp_pending_actions") return {
   insert(row) {
    articleDraft = { ...row, id: confirmationId, expires_at: "2099-01-01T00:00:00Z" };
    return { select: () => ({ single: async () => ({ data: articleDraft, error: null }) }) };
   },
   select() { return this; },
   eq() { return this; },
   async maybeSingle() { return { data: articleDraft, error: null }; }
  };
  const listing = ["topic_items", "topic_claims", "topic_teams", "topic_team_members", "user_directory", "activities", "activity_topic_links"];
  assert.ok(listing.includes(table), table);
  return {
   select() { return this; },
   eq() { return this; },
   order() { return this; },
   async maybeSingle() { return { data: topic, error: null }; },
   async range() { return { data: table === "topic_items" && topic ? [topic] : [], error: null }; }
  };
 },
 async rpc(name, { p_id }) {
  assert.equal(p_id, articleDraft.id);
  if (name === "approve_mcp_pending_action") {
   articleDraft.approved_at = "2026-12-05T00:00:00Z";
   return { data: true, error: null };
  }
  assert.equal(name, "execute_mcp_article_action");
  assert.ok(articleDraft.approved_at);
  topic = { id: activity, ...articleDraft.payload.values };
  articleDraft.consumed_at = articleDraft.approved_at;
  return { data: { sucesso: true, artigo_id: topic.id }, error: null };
 }
};
assert.equal((await run("preparar_artigo", { operacao: "cadastrar" }, profileDb("student"), { id })).estado, "SEM_PERMISSAO");
await assert.rejects(() => run("preparar_artigo", {
 operacao: "cadastrar", titulo: "Artigo", disciplina: "Redes", link_pdf: "javascript:alert(1)"
}, articleDb, { id }), /link HTTP ou HTTPS/);
assert.equal(articleDraft, undefined);
const confirmArticle = confirmed => run("confirmar_acao", {
 proposta_id: confirmationId, confirmado_na_conversa: confirmed
}, articleDb, { id });
async function assertListedPdf(expectedPdf, expectedNotes) {
 const { artigos: [listed] } = await run("listar_artigos", { artigo_id: activity }, articleDb, { id });
 assert.equal(listed.artigo_id, activity);
 assert.equal(listed.link_pdf, expectedPdf);
 assert.equal(listed.observacoes, expectedNotes);
}

for (const tipo of ["Artigo", "Tema"]) {
 topic = undefined;
 const creation = await run("preparar_artigo", {
  operacao: "cadastrar", titulo: tipo, tipo, disciplina: "Redes", regra: "compartilhado",
  observacoes: observations, link_pdf: topicPdf, prazo: "2099-01-01T00:00:00Z"
 }, articleDb, { id });
 assert.equal(creation.resumo.link_pdf, topicPdf);
 assert.equal(creation.resumo.observacoes, observations);
 assert.equal(articleDraft.action_type, "manage_articles");
 assert.equal(articleDraft.payload.values.allow_multiple_teams, true);
 assert.equal(articleDraft.payload.values.notes, `${observations}\n${topicPdf}`);
 await confirmArticle(false);
 assert.equal(topic, undefined);
 assert.equal((await confirmArticle(true)).artigo_id, activity);
 await assertListedPdf(topicPdf, observations);

 const edit = args => run("preparar_artigo", { operacao: "editar", artigo_id: activity, ...args }, articleDb, { id });
 await edit({ titulo: "Título revisado" });
 assert.equal(articleDraft.payload.values.notes, topic.notes);
 await confirmArticle(true);
 await edit({ observacoes: "Novas anotações" });
 assert.equal(articleDraft.payload.values.notes, `Novas anotações\n${topicPdf}`);
 await confirmArticle(true);
 await assertListedPdf(topicPdf, "Novas anotações");

 await edit({ link_pdf: replacementPdf });
 assert.equal(articleDraft.payload.values.notes, `Novas anotações\n${replacementPdf}`);
 await confirmArticle(true);
 await assertListedPdf(replacementPdf, "Novas anotações");

 const removal = await edit({ link_pdf: "" });
 assert.equal(removal.resumo.link_pdf, null);
 assert.equal(articleDraft.payload.values.notes, "Novas anotações");
 await confirmArticle(true);
 await assertListedPdf(null, "Novas anotações");
}
assert.deepEqual(splitTopicNotes(`  ${observations}\r\n  ${topicPdf}  \r\n`), { observations, pdfUrl: topicPdf });
assert.deepEqual(splitTopicNotes(`Veja ${topicPdf}`), { observations: `Veja ${topicPdf}`, pdfUrl: null });
assert.equal(splitTopicNotes("javascript:alert(1)").pdfUrl, null);
assert.equal(supportsTopicPdf("Outro"), false);
const {db:expired,calls:expiredCalls}=proposalDb("create_activity",false,"2000-01-01T00:00:00Z");
await assert.rejects(()=>run("confirmar_acao",{proposta_id:confirmationId,confirmado_na_conversa:true},expired,{id}),/expirou/);
assert.equal(expiredCalls.length,0);
console.log("MCP chat confirmation tests: preparation and explicit confirmation for all write actions OK.");
console.log("MCP activity edit: permission, draft, unchanged fields, validation OK.");
console.log("MCP smoke OK: discovery, OAuth, missing fields, unknown people, personal-only fallback, approval proposal.");
