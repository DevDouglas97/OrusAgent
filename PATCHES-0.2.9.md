# Orus 0.2.9: entrada de patches sem ambiguidade

Esta revisão mantém as 15 ferramentas e o plano/continuação por arquivo da 0.2.8. Amplia somente o nome aceito para o texto de `preview_patch`, explicita o contrato e torna a auditoria de origem inequívoca.

## Exatamente um campo textual

Use `{ "patch": "..." }` (canônico, preferido) **ou** `{ "patch_bytes": "..." }` (alias textual). Ambos representam o mesmo texto UTF-8 completo, não número, base64, Buffer ou array. O schema publica `oneOf` e `additionalProperties: false`; a implementação também verifica exclusividade e tipo, sem depender do provedor.

São rejeitados campos ausentes, ambos simultaneamente, valores não string, campos desconhecidos, texto vazio e envelope malformado. Na fronteira JSON do agente, nomes de campo de topo literalmente repetidos também são rejeitados, inclusive quando usam escapes equivalentes, antes de executar qualquer ferramenta da rodada.

O texto continua começando com `*** Begin Patch` e terminando com `*** End Patch`, com seções `*** Add File:` ou `*** Update File:` e hunks estritos. Não inclua cercas Markdown. O parser não foi alterado: delete/move/rename, CRLF, binários, alvos duplicados, caminhos bloqueados e hunks ambíguos continuam proibidos. Não há tentativa de reparar ou adivinhar um patch inválido.

## As mesmas proteções

A prévia não grava arquivos do projeto ou backups. Um patch combinado continua exigindo aprovação manual **para cada arquivo**, inclusive em `--auto`. `apply_patch` não mudou de schema nem de fluxo: snapshots, revalidação de todos os alvos, estados parciais e tokens de continuação permanecem conforme o [contrato 0.2.8](PATCHES-0.2.8.md). São 15 ferramentas em build e no máximo 9 em plan/read-only, antes de denies.

Não há transação multifarquivo, aprovação em lote, rollback global, journal durável ou lock entre processos. Use um único escritor. Após interrupção, inspecione o estado atual e gere nova prévia.

## O que a auditoria pode provar

Na **0.2.8**, `runtime.mjs` convertia `args.patch` em `args.patch_bytes` **numérico**. Portanto, encontrar esse nome no log não comprova que o modelo enviou um alias: pode ser apenas o contador gerado internamente. A causa exata da falha anterior não está estabelecida por esse metadado.

Na **0.2.9**, a auditoria de `preview_patch` registra somente `input_field` (`patch`, `patch_bytes`, `both` ou `missing`), `input_type` e `patch_bytes` numérico (tamanho após sanitização; zero quando não há um único texto). Nenhum argumento original, incluindo campos desconhecidos, nem o diff completo é persistido por essa auditoria. Isso também se aplica a chamadas rejeitadas.

## Limite da validação

Testes simulados, inclusive SSE fragmentado e terminal PTY real, validam o protocolo e as proteções locais; não medem o raciocínio de um modelo real. Nenhuma chamada real NVIDIA ou uso de segredo foi feito nesta etapa. O coordenador fará o reteste com `nvidia/nemotron-3-ultra-550b-a55b`. Aceitar o alias **não garante** que patches malformatados produzidos pelo modelo passem no parser.
