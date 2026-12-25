# Orus 0.2.7: revisar vários arquivos, aplicar um por vez

A novidade é uma prévia completa de alterações combinadas. O modelo propõe um patch, `preview_patch` valida todos os arquivos e mostra o diff ao operador. A gravação continua separada: `apply_patch` aplica **somente um arquivo escolhido**, com confirmação manual obrigatória, inclusive em `--auto`.

Esta é a alternativa conservadora prevista para a entrega. **Não existe transação multifarquivo nem promessa de rollback de um projeto inteiro.** Aprovar um arquivo não aprova os demais. Após a tentativa de aplicação, a prévia é consumida, inclusive em negação ou conflito; para continuar, o modelo precisa gerar outra prévia sobre o estado atual. Não há alegação de paridade completa com OpenCode.

## Um exemplo pequeno

Supondo que `app.mjs` contenha `export const value = 1;` e termine em LF:

```text
*** Begin Patch
*** Update File: app.mjs
@@
-export const value = 1;
+export const value = 2;
*** Add File: note.txt
+Valor atualizado.
*** End Patch
```

O texto precisa terminar em LF depois de `*** End Patch`. Não é um patch Git/unified genérico: só o envelope acima e `@@` sem números são aceitos na entrada. A saída de prévia é um diff integral `---`/`+++`, com linhas `-`/`+`; não é uma nova entrada para o parser.

Chamadas da ferramenta:

```json
{"patch":"*** Begin Patch\n*** Update File: app.mjs\n@@\n-export const value = 1;\n+export const value = 2;\n*** Add File: note.txt\n+Valor atualizado.\n*** End Patch\n"}
```

`preview_patch` devolve `preview_id`, lista de arquivos e `diff`, com `changed: false` e `truncated: false`. O host CLI/TUI também mostra a prévia, sem depender de o modelo repeti-la. Depois, `apply_patch` recebe:

```json
{"preview_id":"UUID retornado na prévia","path":"app.mjs"}
```

A confirmação mostra novamente o diff completo do arquivo escolhido e informa que `note.txt` não será aplicado. Na TUI, PageUp/PageDown permitem rever o histórico. Digitar `sim` confirma; qualquer outra resposta nega. Sem terminal interativo, não há aplicação, mesmo em `--auto`. As prévias vivem somente na memória da instância de ferramentas: não são restauradas de sessões; no máximo quatro ficam disponíveis, com descarte das mais antigas.

## O que é aceito

Somente `Add File` e `Update File`, até 16 alvos e patch total de 64 KiB. Cada arquivo deve ser texto UTF-8 válido, com resultado até 128 KiB. O diretório de destino já precisa existir; esta ferramenta não cria diretórios do projeto. Add exige destino ausente e produz texto terminado em LF. Update exige destino existente e preserva a presença ou ausência de LF final.

Cada hunk de Update deve conter ao menos uma linha removida e uma adicionada; contexto é opcional, mas a sequência anterior deve ocorrer exatamente uma vez. Hunks devem estar ordenados e não podem se sobrepor. Não há busca aproximada ou escolha silenciosa entre ocorrências ambíguas. Arquivos CRLF não são normalizados: são recusados neste fluxo.

A prévia inclui todo o conteúdo anterior/posterior com prefixos de diff. Se exceder 48.000 bytes ou 8.000 linhas, a proposta é recusada e deve ser dividida. Não existe aprovação de diff truncado. Isso mantém uma prévia individual dentro dos limites do histórico da TUI; segredos conhecidos continuam redigidos pelo host, em melhor esforço.

## O que é recusado

Caminhos absolutos, componentes `.` ou `..`, barras invertidas, caminhos vazios/não canônicos, destinos duplicados, caminhos sensíveis bloqueados pelas ferramentas existentes, links simbólicos, hard links e arquivos não regulares. Também são recusados binários, NUL, Unicode inválido, controles de terminal/C1/bidi, diretivas desconhecidas, deletes, moves, renames, hunks malformados, vazios, ambíguos ou fora de ordem. Remover linhas em um Update é permitido; excluir arquivos por patch não é.

## Aprovação e política

`apply_patch` usa o aprovador manual do host; o aprovador automático não é chamado. `deny` em `apply_patch`, `write_file` ou `replace_text` bloqueia a aplicação. Regras específicas continuam tendo a precedência já existente sobre `*`; o resultado efetivo `deny` nunca é sobreposto por `--auto`. `preview_patch` respeita sua própria regra `ask`/`deny`. Plan/read-only mantêm apenas a prévia disponível e bloqueiam aplicação em chamada direta.

As 13 ferramentas anteriores mantêm seus schemas. O catálogo passa a 15 ferramentas em build e 9 em plan/read-only, antes dos denies. Nenhuma resposta de `question`, sessão, arquivo de contexto ou conteúdo do patch concede autorização.

## Gravação e recuperação

A implementação de aplicação é restrita a Linux com `/proc/self/fd`; outros ambientes falham fechados neste fluxo. Todos os alvos da prévia são revalidados antes e depois da aprovação. O escritor verifica novamente bytes, identidade, metadados, links e diretórios do arquivo escolhido depois de preparar tudo e antes do commit.

Para Update, prepara um arquivo temporário completo no mesmo diretório, sincroniza seus bytes, mantém os bits de permissão comuns do original e cria backup privado em `.orus/backups`. Só então substitui o destino com um único `rename`. Add usa publicação atômica sem sobrescrever um destino que tenha aparecido. Acesso a staging e backups usa descritores de diretório e operações sem seguir links. Falha ou parada antes do commit conserva o destino e limpa os temporários/backups preparados. Pastas privadas recém-criadas podem permanecer vazias.

O histórico de undo/redo é registrado somente depois do commit confirmado. Undo/redo permanece manual, individual e sujeito a conflito/política; undo de Add remove somente o arquivo criado, não o diretório. Uma nova edição limpa redo. Backups não são apagados ao desfazer. Não há reversão de shell, processos ou outras ferramentas.

Atomicidade aqui significa publicação indivisível **de um arquivo**, não durabilidade transacional após queda de energia. Não há lock entre processos nem compare-and-swap de filesystem contra um agente hostil alterando caminhos na janela final de sistema; use um único escritor e não trate o processo como sandbox. Uma falha de auditoria posterior ao commit pode interromper a tarefa sem desfazer uma alteração já publicada; não repita a operação sem verificar o arquivo. Falha de limpeza posterior à publicação é informada como aviso, não como uma falsa ausência de commit.

## Privacidade e validação

A auditoria registra metadados da prévia, não o patch/diff completo. Sessões opt-in podem guardar o resultado sanitizado, como já ocorre com outras leituras, e o modelo recebe os resultados. Não inclua dados confidenciais.

A entrega usa Node.js 22.22.1 e somente biblioteca padrão. Os testes desta revisão são locais, com mocks de protocolo e terminais; não houve chamada à API NVIDIA, leitura de credenciais, instalação ou acesso ao Zino-HD. O sucesso de streaming em 0.2.6 com `nvidia/nemotron-3-ultra-550b-a55b` é informação repassada pelo coordenador, não um novo teste desta versão. Resultados efetivamente executados estão em `VALIDACAO-0.2.7.md` e `TESTES.txt`.
