# Orus 0.2.10: patches com envelope compatível

A revisão corrige uma rigidez do parser: o marcador `*** End Patch` agora pode ser seguido de **zero ou um LF final**. O início continua sendo exatamente `*** Begin Patch` seguido de LF; todas as linhas do corpo continuam estritas. As 15 ferramentas e a aprovação manual por arquivo permanecem.

## O que melhorou

A ferramenta e o prompt agora trazem exemplos completos de Add/Update, explicam LF real versus barra+n literal e exigem `@@` sozinho para Update. Ao recusar o envelope, a mensagem indica categorias fixas de início/final e se existe barra+n literal. Não ecoa corpo, caminho, prefixo ou sufixo da entrada. A flag de barra+n apenas informa ocorrência; uma ocorrência dentro de código válido não é, sozinha, um erro.

O modelo é orientado a corrigir o texto e pedir outra prévia, sem repetir o mesmo patch inválido nem contornar a revisão com shell ou outra escrita. Isso é orientação ao modelo, não garantia de comportamento nem novo retry automático de rede.

Use exatamente um campo textual: `patch` (preferido) ou `patch_bytes` (alias do mesmo texto). Campos desconhecidos, ambos, nenhum, valores não string e chaves JSON duplicadas continuam proibidos.

Exemplo Add completo:

```text
*** Begin Patch
*** Add File: novo.txt
+conteúdo
*** End Patch
```

Exemplo Update completo:

```text
*** Begin Patch
*** Update File: existente.txt
@@
-antigo
+novo
*** End Patch
```

Não inclua as cercas Markdown na chamada. Leia o arquivo antes de construir Update; `-antigo` deve corresponder ao conteúdo real. LF opcional no envelope não altera o conteúdo: Add continua terminando em LF; Update preserva a presença ou ausência de LF do arquivo original.

## O que não mudou

Não há trim, unescape, conversão CRLF, extração de bloco Markdown, correção de hunk ou adivinhação de contexto. Espaços ou linhas extras fora do envelope, texto externo, CR/CRLF, controles, surrogate inválido, delete/move/rename, caminhos inseguros, duplicatas e hunks ambíguos continuam recusados. Os limites de 64 KiB de patch, 16 alvos, 128 KiB de saída e prévia integral de até 48.000 bytes/8.000 linhas continuam.

`preview_patch` não altera arquivos do projeto ou backups e não emite token quando falha. A auditoria operacional pode registrar a tentativa, mantendo apenas metadados dos argumentos e a mensagem de erro. O formato da auditoria não foi alterado nesta revisão.

`apply_patch` mantém `{preview_id,path}`, aprovação manual por arquivo inclusive em `--auto`, consumo do token, snapshots, revalidação e continuação de uso único com `next_preview_id`. Política, escritor atômico, undo/redo, sessões e streaming não foram modificados. Consulte também [o contrato de continuidade](PATCHES-0.2.8.md) e [o contrato de nomes de argumentos](PATCHES-0.2.9.md).

Sem transação multifarquivo, aprovação em lote, rollback global, journal durável ou lock entre processos. Use um único escritor. Após interrupção, inspecione o estado atual antes de gerar nova prévia.

## O que o erro anterior permite concluir

O log do reteste 0.2.9 confirma `input_field=patch`, `input_type=string` e `Invalid patch envelope`. Não preserva o corpo: **não é possível confirmar que faltou LF final**. Essa incompatibilidade foi reproduzida localmente e corrigida; outras causas continuam possíveis. Os diagnósticos novos ajudam o próximo teste sem armazenar o patch inteiro.

## Reteste NVIDIA

O modelo escolhido permanece `nvidia/nemotron-3-ultra-550b-a55b`. Nesta etapa não houve chamada real, leitura de segredo nem acesso ao Zino-HD; o coordenador executará o teste já autorizado com a chave salva e dados descartáveis no Sandbox.

O reteste deve distinguir prévia aprovada de escrita efetiva, aprovar cada arquivo separadamente, usar o token seguinte correto, executar os cinco testes do exercício e conferir arquivos e estados. Uma nova recusa deve ser relatada com o diagnóstico efetivo, sem afirmar que a compatibilidade real está resolvida apenas por testes simulados. Nunca repetir uma aplicação já confirmada após resposta ambígua.
