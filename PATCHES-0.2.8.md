# Orus 0.2.8: plano em memória e commits individuais

A versão mantém a prévia combinada da 0.2.7 e acrescenta continuidade de plano entre commits individuais. Não há transação ou atomicidade global. A escolha é deliberadamente conservadora: commit por arquivo sem journal durável, locks e fsync de diretórios não permite recuperação confiável após crash; rollback pode sobrescrever alterações externas e também falhar.

## Plano e sequência de aplicação

`preview_patch(patch)` valida até 16 alvos Add/Update, sem gravar, e devolve um `plan_id` estável e `file_statuses`, por exemplo:

```json
{"plan_id":"plan-id","file_statuses":[{"path":"app.mjs","status":"pending"},{"path":"note.txt","status":"pending"}]}
```

`apply_patch` conserva o schema `{preview_id,path}`. Cada invocação solicita confirmação manual para exatamente um arquivo, inclusive em `--auto`; aprovação de um não aprova os demais. A prévia/token da invocação é consumida. Após commit confirmado, o resultado inclui `applied:true`, `changed:true`, `status` (`partially_applied` ou `complete`), `complete`, `remaining_not_applied`, `file_statuses`, `plan_id` e, se houver alvos íntegros restantes, `next_preview_id`. Passe esse valor na chamada seguinte como `preview_id`.

O plano atualiza o arquivo confirmado para `applied`; os restantes ficam `pending`. O status contabiliza commits feitos nesse plano, não monitora continuamente o filesystem. `undo` e `redo` continuam individuais.

## Revalidação, invalidação e tokens

Todos os alvos são revalidados antes e depois de cada confirmação, inclusive os já aplicados, contra seus snapshots pós-commit. Alteração externa, undo/redo ou conflito invalida a continuação: não assuma que o plano ainda pode prosseguir. Negação, parada ou conflito não emite token de continuação. A política pode recusar a ação antes de consumir token.

Há no máximo quatro tokens disponíveis em memória na instância inteira, somando prévias novas e continuações; não são persistidos nem restaurados ao retomar sessões. Token ausente/inválido ou plano invalidado exige nova prévia após tratar a causa. Não gere uma prévia nova automaticamente quando o token de continuação foi emitido e permanece válido.

Se, após commit real, falhar a preparação da continuação, o resultado mantém o commit verdadeiro e traz `continuation_warning` e `next_preview_id:null`; não há rollback. Se falhar o registro do histórico, retorna `history_warning` e não emite token. Em ambos os casos, verifique o arquivo e não repita cegamente a escrita.

Se a auditoria falhar após um commit, a execução sinaliza explicitamente o arquivo já aplicado e os pendentes; a continuação não é entregue ao chamador. A falha continua interrompendo a operação, não desfaz o commit e não autoriza repetição. Erros críticos de segurança/parada conservam sua classificação fatal.

## Garantias e limites

Cada chamada publica no máximo um arquivo de forma atômica individual, com as salvaguardas de staging/backup da implementação. Isso não constitui atomicidade de plano: não há journal durável, locks entre processos ou fsync de diretórios que assegurem recuperação confiável após crash. Tentar rollback pode sobrescrever alteração externa e também falhar. Não se promete rollback automático ou recuperação de conjunto.

Mantêm-se os limites de parsing, paths, conteúdo e aprovação documentados na [especificação](ESPECIFICACAO.md) e no contrato histórico [PATCHES-0.2.7.md](PATCHES-0.2.7.md). O catálogo continua com 15 ferramentas; TUI, streaming, sessões, plan/build, instruções do projeto, permissões por ferramenta, `question` e defaults de segurança não mudam.

Sem chamada à API NVIDIA real, leitura de credenciais ou acesso ao Zino-HD. O modelo escolhido continua `nvidia/nemotron-3-ultra-550b-a55b`; teste real está reservado ao coordenador. Este contrato não declara resultados ou contagens de testes.
