# Integração Organiza Isso (ChatGPT e Claude)

Servidor MCP: `https://organizaisso.vercel.app/api/mcp`.

## Ferramentas
- Consultas: `listar_atividades`, `listar_grupos`, `listar_pessoas`, `listar_notificacoes`, `verificar_permissao_cadastro`.
- Preparação: `preparar_atividade`, `preparar_edicao`, `preparar_conclusao`.
- Execução: `confirmar_acao`, com `proposta_id` e `confirmado_na_conversa: true` depois de confirmação explícita da pessoa.

## Artigos & Equipes

- Cada artigo ou tema tem um prazo de escolha. Quando vinculado a uma atividade de distribuicao, herda a ultima data dessa atividade. Sem vinculo, informe o campo `prazo` (ISO 8601 com fuso horario) em `preparar_artigo`. A consulta retorna `prazo` e `prazo_encerrado`; escolhas novas sao bloqueadas no servidor e no banco apos o prazo. Escolhas anteriores e acesso ao PDF sao preservados.

- Consulte `listar_artigos` para encontrar artigos ou temas, abrir o link do PDF e conferir disponibilidade, escolhas, integrantes e atividades vinculadas. Consulte `listar_disciplinas` para obter o nome cadastrado da disciplina.
- Após verificar a permissão de cadastro, use `preparar_artigo` para publicar, editar ou excluir um artigo ou tema. Envie o endereço HTTP(S) em `link_pdf`. URLs de arquivos do Google Drive funcionam sem a extensão `.pdf`. O MCP usa o mesmo armazenamento do formulário manual, com a URL em linha própria. A consulta retorna `link_pdf` separado das observações. Para editar, omita `link_pdf` para preservá-lo, informe outro endereço para substituí-lo ou envie `""` para removê-lo. Cadastros usam a regra exclusiva por padrão.
- Use `listar_equipes_artigos` para consultar equipes e convites. Use `preparar_escolha_artigo` para escolher ou remover uma escolha de uma equipe específica. Se houver mais de uma equipe possível, confirme qual usar. A escolha exige que a conta seja integrante aceita. As funções do site aplicam as regras de exclusividade e de escolha por atividade.
- Use `preparar_equipe_artigos` para criar ou editar equipes e `preparar_convite_equipe_artigos` para aceitar, recusar ou cancelar convites pendentes. Só a pessoa responsável pode editar a equipe ou cancelar convites enviados.
- Use `preparar_vinculo_artigo` para adicionar ou remover uma referência na tela da atividade. O campo `atividade_id` de `preparar_artigo` controla a distribuição por equipes, que requer uma atividade em dupla ou grupo da mesma disciplina.
- As preparações acima seguem o mesmo fluxo de `confirmar_acao` das atividades. O banco aplica a ação e consome a proposta na mesma transação.

Para ativar a escrita de Artigos & Equipes em um ambiente existente, aplique a migração [20261205002500_mcp_articles_and_teams.sql](../supabase/migrations/20261205002500_mcp_articles_and_teams.sql) no projeto Supabase antes de usar as novas propostas. As consultas usam as tabelas existentes.

## Confirmação na própria conversa (sem abrir outra aba)
1. O assistente verifica as permissões da conta OAuth quando necessário e reúne os dados.
2. Uma das ferramentas `preparar_*` valida e cria uma proposta da conta, com resumo e expiração de 20 minutos. A alteração solicitada fica pendente.
3. O assistente apresenta o resumo completo **na conversa** e pergunta se a pessoa confirma aquela operação específica.
4. Se a resposta for negativa, ambígua ou inexistente, **não executa**. Se a pessoa confirmar explicitamente na conversa, o assistente chama `confirmar_acao` com o ID da proposta e `confirmado_na_conversa: true`.
5. O MCP registra a aprovação da proposta por meio da RPC do próprio usuário e executa a RPC aplicável; o banco verifica propriedade, prazo, permissões e impede repetir a mesma gravação.
6. O assistente só comunica sucesso quando a resposta for `sucesso: true`, e consulta a atividade novamente quando apropriado.

**Nota de segurança:** a confirmação na conversa é afirmada pelo cliente MCP, não comprovada independentemente pelo banco por meio de outra interface. Assim, o controle depende de o assistente respeitar a resposta do usuário. A proteção OAuth/RLS e as permissões do banco permanecem ativas. É uma troca deliberada de conveniência por uma aprovação menos independente.

A página antiga `confirm-action.html` pode continuar acessível para propostas anteriores, mas não faz parte do fluxo novo e não deve ser enviada pelo assistente.

## Regras mantidas
- Cadastro e edição globais exigem papel `owner`, `admin` ou `editor`. Sempre consultar `verificar_permissao_cadastro` antes de pedir campos.
- No cadastro, ofereça incluir um link opcional para o PDF do material. Se a pessoa fornecer um endereço HTTP ou HTTPS, envie-o em `preparar_atividade.link_material` e mostre-o no resumo para confirmação. O cadastro também funciona sem link.
- Edição conserva o ID, modalidade, prazo, pontuação e participantes; nunca cria atividade duplicada.
- Conclusões em dupla/grupo conferem IDs reais. Para colegas sem conta, perguntar antes de anotar nomes na Descrição personalizada (opcional); nunca criar membros fictícios.
- A função `trg_notify_new_activity` gera avisos quando uma nova atividade é cadastrada. Push depende de inscrição válida no dispositivo.

## Testes
- `node --env-file=.env.local scripts/mcp-smoke.mjs` testa a descoberta do MCP, permissão, propostas, confirmação ausente/afirmativa, edição e conclusão.
- Claude e ChatGPT usam o mesmo servidor MCP; após atualizar a versão, abra conversa nova para recarregar ferramentas.
