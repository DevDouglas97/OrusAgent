# Especificação do Orus — base histórica 0.2.10, atualizada até a 0.2.16

> **Leia primeiro (0.2.21):** este documento nasceu na 0.2.10 e recebeu acréscimos até a 0.2.16; ele **não** descreve sozinho o comportamento atual. Para a 0.2.21 valem, nesta ordem, o topo do `README.md` e o `CHANGELOG.md` (0.2.17–0.2.21). Trechos abaixo que dizem o contrário estão superados, em especial: compactação de contexto existe desde a 0.2.18; `Retry-After` é respeitado e há failover também em 401/403 (pausa longa de autenticação) desde a 0.2.18; a auditoria `acoes.jsonl` tem rotação (5 MiB × 3) desde a 0.2.19; e `/especificar`, diff colorido e `/mapa` entraram nas 0.2.20–0.2.21. O restante fica como registro histórico das decisões de cada versão.

## Identidade e finalidade

Orus tem escopo padrão de programação. Homelab é opcional e requer escolha explícita; não é uma ferramenta geral. Identidade não garante resultados corretos nem constitui controle técnico de permissão.

## Variante e ferramentas

Esta versão é incremental sobre 0.2.9. Mantém 15 ferramentas em build e 9 em plan/read-only, antes dos denies. Os 14 descritores não afetados são preservados; apenas as descrições de preview_patch foram ampliadas. O contrato aceita exatamente um texto patch ou patch_bytes, com End Patch com/sem LF final. Veja [PATCHES-0.2.10.md](PATCHES-0.2.10.md). O fluxo continua conforme [PATCHES-0.2.8.md](PATCHES-0.2.8.md): plano em memória e commits individuais com confirmação manual por arquivo; não há atomicidade global. Não instala OpenCode nem reivindica paridade total.

| Ferramenta | Comportamento |
|---|---|
| `list_files` | Lista arquivos respeitando limites/exclusões. |
| `read_file` | Lê UTF-8 até 128 KiB; leitura dedicada bloqueia hardlinks. |
| `write_file` | Escreve arquivo; aprovação requerida, exceto `--auto`. |
| `replace_text` | Substitui texto; aprovação requerida, exceto `--auto`. |
| `run_command` | Executa comando/shell sem sandbox; aprovação requerida, exceto `--auto`. |
| `find_files(pattern,path,max_results)` | Busca substring literal em nomes. |
| `search_text(query,path,case_sensitive,max_results)` | Busca literal em conteúdo. |
| `read_lines(path,start_line,end_line)` | Lê intervalo limitado de linhas. |
| `preview_edit(path,old_text,new_text)` | Prévia de ocorrência única, diff simples `-`/`+` não aplicável, sem escrita. |
| `project_info` | Lê `package.json`, scripts e contagens; não executa nem instala. |
| `check_syntax(path)` | `.js`, `.mjs`, `.cjs` (`node --check`) ou `.py` (`python3 -I -B -c` com `compile()`); não executa o arquivo nem grava bytecode, mas é processo e exige aprovação. |
| `run_tests(paths)` | Lista explícita 1–20, de uma só linguagem por chamada: `.test.js/.test.mjs/.test.cjs` com `node --test`, ou Python `test_*.py`/`*_test.py` com `python3 -B -m unittest -v` (nomes de módulo identificadores ASCII, separador `/`, sem repetição). Executa código arbitrário, aprovação necessária; sem descoberta/instalação. |
| `question(header,question,choices?)` | Até 12 opções `{label,description?}`; aceita número, label ou texto livre; uma pergunta por vez, sem seleção múltipla; `/cancel` ou `/cancelar` cancelam. Sem TTY retorna `inputRequired` sem esperar; em `--ciclo` entrada desativada mesmo com TTY. Não autoriza ações: `ask` ainda exige confirmação manual separada e `deny` prevalece. |

| `preview_patch(patch)` | Valida Add/Update, mostra diff integral e retorna preview_id, `plan_id` e estados iniciais por arquivo; sem escrita. |
| `apply_patch(preview_id,path)` | Um arquivo por chamada, aprovação manual sempre; consome token e pode retornar `next_preview_id` para continuação do plano. |

Sem `--auto`, escrita e processos requerem aprovação explícita digitando `sim`; sem TTY são negados. `--auto` aprova as cinco: `write_file`, `replace_text`, `run_command`, `check_syntax`, `run_tests`; política `ask` ainda exige confirmação e `deny` bloqueia. `--mode plan` disponibiliza nove ferramentas (oito inspeções/prévias e `question`) e bloqueia as seis de escrita/processo mesmo em invocação direta e com `--auto`. Padrão `build`; `/mode build` requer ação explícita do operador. `--read-only` permanece restrição permanente, mesmo após `/mode build` e com `--auto`. `--tools` é JSON offline: catálogo máximo de 15/9 (normal/read-only-plan), filtrando denies. `--about` é offline e declara programação como identidade padrão.

## Interface, execução e API

`--tui` acrescenta uma apresentação ANSI preta e dourada, somente em entrada/saída TTY, sem TERM=dumb ou NO_COLOR não vazio. Caso contrário, avisa e usa CLI simples. `--tui-demo` é prévia offline sem API ou ferramentas. O olho de Orus (pixel art 11x5 com cores de fundo ANSI de 256 cores, 22x5 células) ocupa as cinco primeiras linhas do cabeçalho à direita quando o terminal tem ao menos 64 colunas e 14 linhas; abaixo disso, aparece uma miniatura ASCII na linha de status. O estado vem do texto do status (ocioso, pensando, ferramenta, aprovação, erro) e a animação repinta só as cinco linhas do olho, guardando e restaurando cursor e atributos (ESC 7/ESC 8). `ORUS_NO_EYE=1` remove o olho; `ORUS_NO_ANIMATION=1` o mantém parado. As saídas offline existentes não recebem ANSI. O histórico visual é limitado a 96 mil caracteres/16 mil linhas, com PageUp/PageDown; metadados se adaptam ao tamanho. A TUI não altera `--auto`, `--read-only`, PARAR ou a exigência de `sim`. Controles ANSI/OSC/C1/bidi vindos de dados são removidos; erro de sanitização omite o conteúdo. Renderização por eventos, sem polling visual. CLI simples é a opção recomendada para systemd.

Node.js >=22, alvo Linux, JavaScript puro, sem dependências npm/binários nativos. Runtime validado informado: Node 22.22.1. `npm test` sem install. Opções: `--project`, `--model`, `--base-url`, `--max-steps` (12 padrão, máximo 50), `--version`, `--help`, `--read-only`, `--mode plan|build`, `--sessions`, `--new-session`, `--resume UUID`, `--list-sessions`, `--init`, `--permissions ARQUIVO`, `--permissions-check`, `--no-project-context`, `--tools`, `--about`, `--doctor`, `--stream`, `--no-stream`.

API remota OpenAI Chat Completions/ferramentas. `ORUS_API_KEY`, `ORUS_MODEL` obrigatórias; aliases `OPENAI_API_KEY`, `OPENAI_MODEL`; `ORUS_BASE_URL` opcional, padrão `https://api.openai.com/v1`, alias `OPENAI_BASE_URL`. `ORUS_*` prevalece. Não carrega `.env`, não inclui credenciais nem modelo local. Esta revisão não chama API real; streaming 0.2.6 bem-sucedido foi informado pelo coordenador, não retestado aqui.

## Patch: continuidade por arquivo (0.2.8)

`preview_patch` retorna `plan_id` estável e `file_statuses` (`pending`/`applied`). Schema de `apply_patch` permanece `{preview_id,path}`; cada arquivo requer confirmação manual, inclusive em `--auto`, e cada token é consumido. Após commit, retorna `applied:true`, `changed:true`, `status` `partially_applied` ou `complete`, `complete`, `remaining_not_applied`, `file_statuses`, `plan_id` e `next_preview_id` se houver alvos íntegros pendentes. A chamada seguinte passa esse token como `preview_id`. Todos os alvos, inclusive já aplicados usando snapshot pós-commit, são revalidados antes/depois de cada confirmação. Undo/redo ou alteração externa invalida continuação. No máximo quatro tokens em memória, não restaurados por sessão; negação, stop ou conflito não emitem continuação, e política pode recusar antes do consumo.

Falha após commit ao preparar continuação retorna o commit verdadeiro com `continuation_warning` e `next_preview_id:null`, sem rollback; falha de histórico retorna `history_warning` e não emite token. Status é o resultado dos commits deste plano, não monitoramento contínuo. Undo/redo é individual. Não existe atomicidade global: sem journal durável, locks e fsync de diretórios, recuperação após crash não é confiável; tentar rollback pode sobrescrever alterações externas e falhar. O escritor mantém staging, fsync dos bytes, backup privado e publicação atômica individual. Propostas acima dos limites são recusadas; log omite patch/diff completos.

## Streaming opt-in

`--stream` liga streaming SSE no endpoint OpenAI Chat Completions `/chat/completions`; o default é `false`. `--no-stream` força a resposta JSON legada. Na presença de ambas, vale a última flag na ordem da linha de comando. Não muda catálogo, schemas, aprovações, política, modos ou aparência preta/dourada da TUI.

O parser SSE processa fragmentos UTF-8, linhas CRLF e campos `data:` multilinha. Limites por resposta: máximo 2 MiB, timeout total 120 s e 16 chamadas de ferramenta. O stream só é considerado completo com `finish_reason` igual a `stop` ou `tool_calls` e evento `[DONE]`. Todas as chamadas/argumentos recebidos na rodada são acumulados e validados em conjunto; somente após a rodada completa e válida ferramentas podem executar. Em resposta incompleta, erro, `length` ou `content_filter`, nenhuma ferramenta é executada. Prévia parcial não confirma ação e não é persistida em caso de erro.

Não há retries ou fallback automático após erro de rede, para evitar duplicação de custo. Se a resposta a `stream: true` trouxer `Content-Type: application/json`, esse JSON da mesma resposta é aceito como fallback passivo, sem emitir progresso parcial. Provedores que não oferecem SSE neste contrato precisam de `--no-stream`; não são certificados nomes de providers e nenhuma API real foi testada.

Ctrl+C envia sinais de cancelamento; `<projeto>/.orus/PARAR` é verificado por polling de 200 ms e aborta a requisição em andamento. A redação incremental é conservadora e pode reter tokens suspeitos até a conclusão; segredos desconhecidos são tratados em melhor esforço, não é mecanismo para proteger credenciais. Runtime informado Node.js 22.22.1, apenas biblioteca padrão, sem dependências nem runtime bundled.

Não implementado: Responses API; APIs nativas Anthropic/Gemini; reasoning events; streaming multimodal/áudio; uso de tokens exceto quando informado pelo provedor; auto-downgrade. Sem teste de hardware Zino ou API real.

## Sessões e workflow local

Persistência é opt-in: `--sessions` ou `--new-session` cria sessão nova; nunca retoma automaticamente a mais recente. `--resume UUID` retoma UUID explícito; `--list-sessions` lista metadados offline e read-only sem criar arquivos. `/session list|new|resume UUID` somente após opt-in. `/new` limpa conversa em memória ou cria sessão nova. Sessões são JSON em `.orus/sessions`, vinculadas ao root, diretório 700/arquivos 600 e máximo 1 MiB. Sem criptografia, locks entre processos, rotação ou autosumarização. Contexto de 180.000 caracteres falha e pede `/new`. Só tarefas concluídas salvam; falha/interrupção pode perder mensagens recentes sem desfazer efeitos. Conteúdo do projeto pode permanecer em disco e ser enviado novamente à API; sanitização não é infalível. Logs/backups operacionais continuam mesmo sem sessões. Modo/permissões nunca persistidos/restaurados.

`--init` é offline, sem API, shell ou instalação; analisa apenas listagem do projeto e `project_info`, no máximo 20 nomes da raiz e nomes de scripts. Exibe preview integral de ORUS.md e exige `sim` manual mesmo em `--auto`; arquivo preexistente nunca sobrescrito e negação não cria arquivos. `/init` segue o mesmo fluxo manual no chat, onde logs operacionais já podem estar ativos. ORUS.md continua disponível para leitura explícita; carregamento automático de contexto é opcional conforme seção abaixo.

`/undo` e `/redo` exigem sempre confirmação manual, inclusive em `--auto`; só revertem `write_file`, `replace_text`, `apply_patch` e init da execução corrente. Memória global do processo, separada das sessões e não limpa ao iniciar conversa. Até 100 entradas/4 MiB de snapshots; conflitos de conteúdo/links negam. Undo de criação remove apenas arquivo, não diretórios. Não desfaz shell, processos, dependências, Git, transações/projetos/metadados; backups tradicionais seguem ativos. Comandos locais não são tools. `--ciclo` é incompatível com sessions/plan/init para preservar contexto novo e salvaguardas do host observer. Catálogo atual: 15 ferramentas normais, nove read-only.

## Políticas e contexto de projeto (histórico 0.2.3)

`--permissions ARQUIVO` opt-in, relativo ao projeto. JSON estrito `{ "version": 1, "tools": { "*": "ask|deny", "NOME": "ask|deny" } }`; version=1, `*` ou nomes das 15 ferramentas, sem `allow`. Específica prevalece sobre `*`; sem regra mantém default. Snapshot imutável no startup, não recarrega nem de sessão. `--permissions-check` efetivo offline, sem API/.orus. `--tools` oculta denies; `/permissions` local lista regras disponíveis. `deny` também recusa chamada direta. `ask` requer `sim` via controlApprove para qualquer ação, inclusive inspeção e mesmo com `--auto`; sem TTY nega. Undo/redo bloqueia se `write_file` ou `replace_text` deny. Plan/read-only/PARAR preservados; init manual.

Não é sandbox: `run_command`/`run_tests` executam código arbitrário e podem contornar limites. Negar `read_file` não é proteção de caminho, pois outras ferramentas leem; negar processos/escritas dedicadas isoladamente não impede outras vias. Observação host, relatórios, estado e sessões não são ferramentas do modelo nem abrangidos.

Por padrão, o contexto é carregado automaticamente; `--no-project-context` desativa. `src/project-context.mjs` carrega somente `ORUS.md` e `AGENTS.md` da raiz, nessa ordem, antes de cada pedido/ciclo/resume; combinados sem precedência de confiança. Somente ausências ENOENT ignoradas; symlink/hardlink, binário e UTF-8 inválido falham. 32 KiB por arquivo e 48 KiB total, em bytes. Erro/deny/ask recusado interrompe antes da API. `--no-project-context` desliga auto-load, mas leituras explícitas continuam. `/context` local lista metadados sem corpo. Sanitizado como mensagem user efêmera, nunca system; não salvo automaticamente no histórico, mas modelo pode repetir e leitura explícita persiste. Sem glob, URLs, herança ou referência recursiva; texto nunca altera política.

OpenCode documenta allow/ask/deny, padrões por comandos/caminhos e por agente; AGENTS com hierarquia/globs/global. Orus não afirma paridade. Faltam LSP/diagnóstico, aplicação transacional multifarquivo, compactação de contexto, integrações, subagentes e MCP.

## Question, logs e sessões

Texto de pergunta/resposta não é registrado em logs: somente metadados. Respostas retornam à API. Sessões opt-in podem guardar conteúdo sanitizado; redação não é infalível e question não deve ser usado para credenciais. `question` não concede autorização/permissão; `ask` mantém confirmação manual separada e `deny` prevalece. Referência de interação: [OpenCode Question tool](https://opencode.ai/docs/tools/#question); implementação incremental, não instalação nem paridade total.

## Segurança, limites e comportamento operacional

- Arquivo UTF-8 até 128 KiB; pedido 24.000 caracteres; contexto local 180.000; resposta API 2 MiB/120 s.
- Busca: até 2.000 entradas, profundidade 12, 4 MiB; omite `build`, `dist`, `coverage`, `vendor`, `.cache`, `node_modules`, segredos e symlinks; não honra `.gitignore` personalizado.
- Processos até 60 s e saída local 24.000 caracteres. Shell não é sandbox e pode acessar fora do projeto. Proteção de caminhos vale apenas para ferramentas dedicadas. TOCTOU e concorrência hostil não eliminados.
- Backups de edições dedicadas em `.orus/backups`; conversas permanecem em memória por padrão. Nenhum retry automático.
- Pedidos, conteúdos lidos, saídas e logs de serviço podem ser enviados à API; bloqueio de segredos não é infalível. Não inclua dados confidenciais.

### Ciclos, estado e auditoria

`--ciclo` e `--tarefa-arquivo` exigidos juntos, mínimo 300 s; tarefa relida a cada ciclo, arquivo regular UTF-8 sem symlink/hardlink até 128 KiB e pedido até 24 mil. Caminho relativo ao cwd da CLI, recomendado absoluto para serviço. Primeiro ciclo imediato, depois espera integral, sem sobreposição; contexto novo em cada ciclo. Estado host em `.orus/estado.json`, anexado ao pedido; registra tentativas concluídas inclusive erro, status e resumo, não histórico completo. Erros comuns API/tarefa/execução permitem próximo ciclo; auditoria/armazenamento falho ou estado inválido interrompe (fail-closed). Mínimo 1,6 s entre chamadas API em auto/ciclo, por processo. Sem coordenação entre instâncias.

`<projeto>/.orus/logs/acoes.jsonl` registra eventos, args/result e aprovação inclusive manuais/negados. `content`, `old_text`, `new_text` até 500 caracteres; saída de comando até últimos 2.000 caracteres com código/sinal/timeout. Sem dump do ambiente; remoção de credenciais conhecidas antes de truncamento/envio, ambiente de filhos filtrado, não infalível. Log local não inviolável, sem rotação. Relatórios `.orus/relatorios/AAAA-MM-DD-HHMM.md`, horário UTC; mesmo minuto pode substituir. Pastas operacionais modo 700, arquivos 600; links rejeitados; escrita temporária/rename para estado e relatórios.

Resultados de leitura são resumidos no JSONL: `read_file` sem corpo; `read_lines` sem linhas; `search_text` com caminhos/números de linha, sem snippets; `preview_edit` sem diff; `project_info` com nomes dos scripts, sem seu conteúdo. A resposta completa continua disponível ao ciclo do modelo, passando pela limpeza de segredos antes do envio à API. Metadados de auditoria e saída de comando não equivalem a isolamento ou sigilo garantido.

`<projeto>/.orus/PARAR` checado antes de cada rodada API/ferramenta, consultas e durante espera até 1 s. Qualquer entrada inclusive symlink pendente para; código de saída 0; arquivo preservado. Não desfaz efeitos nem cancela chamada em andamento (timeout API 120 s, shell 60 s, observador 15 s).

### Homelab opt-in

Somente daemon `--read-only --ciclo` consulta serviços; padrão de programação não coleta serviço. `servicos.txt` pode definir até 20 nomes `.service` únicos, arquivo regular sem links até 16 KiB; ignora comentário/vazios e recusa opções, caminhos, curingas, caracteres shell, templates sem instância. Executa sem shell somente:

```text
/usr/bin/systemctl show --no-pager --property=Id,ActiveState,SubState,Result NOME.service
/usr/bin/journalctl --no-pager --output=short-iso --since "15 minutes ago" --lines 50 --unit NOME.service
```

Lista ausente/inválida: zero comandos. Sem sudo/senha; erro de acesso ao journal é informado, sem alterar permissões. Resultado limitado; contexto observador máximo 64.000 caracteres. Relatório UTC. Modelo retém nove ferramentas read-only; processos fixos do host não autorizam as seis ferramentas mutáveis/processuais.

Units em `deploy/` (observação read-only e melhorias `--auto`) usam conta `orus`, caminhos literais e `ReadWritePaths` limitado ao projeto. `--auto` e `--ciclo` recusam uid 0. Valores de variáveis de ambiente com menos de 8 caracteres não são tratados como segredo na redação. Nenhuma ação foi feita no Zino-HD pela entrega.

## Pacote e validação

API real, permissões reais do journal, systemd real, hardware, Windows/macOS, performance, multi-processo e corridas hostis não validados. Runtime informado Node 22.22.1 e mocks somente; apenas biblioteca padrão Node 22. PREVIA-TUI.png é registro histórico da 0.2.1; TESTES-TERMINAL.txt registra quatro cenários CLI/TUI em PTY real da 0.2.3 com API simulada; a evidência anterior fica em TESTES-TERMINAL-0.2.2.txt. Testes locais com API simulada e runtime informado Node 22.22.1; consulte `TESTES.txt` para resultados finais, sem inferir contagem aqui. Playground incluído no pacote: `playground/src/soma.mjs`, `playground/test/soma.test.mjs`.

## Apêndice: parâmetros das ferramentas 0.1.2 preservados

- `find_files`: `path="."`, `pattern=""`, `max_results=100` (1–200); substring literal sensível a maiúsculas em caminho relativo. Retorna `results`, `scanned`, `skipped`, `truncated`.
- `search_text`: `query` literal não vazia, `path="."`, `case_sensitive=false`, `max_results=50` (1–100); por linha, não regex; até 300 caracteres por trecho, resultados sem ordenação garantida.
- `read_lines`: `path` obrigatório, `start_line=1`, `end_line=start_line+199`; linhas desde 1, máximo 200 por chamada; arquivo inteiro ainda limitado a 128 KiB.
- `preview_edit`: `path`, `old_text` não vazio, `new_text`; exige ocorrência única não sobreposta; prévia `-`/`+` até 8.000 caracteres e contagens; `changed=false` não grava, não é diff Git nem patch.
- `replace_text`: ocorrência única; `new_text` literal, revalida antes de gravar e salva backup anterior.
- `project_info`: sem parâmetros; package.json opcional UTF-8 até 128 KiB; até 20 scripts e contagens de dependências, sem executar/instalar.
- `check_syntax`/`run_tests`: retornam `ok`, status, código de saída, sinal, timeout e saída limitada. Sintaxe aceita depende do Node ou do `python3` instalado; sem `python3`, o status é `python_indisponivel` e `ok` é falso. Não valida tipos, TypeScript, navegador, lógica ou cobertura. Teste Python sem nenhum teste executado nunca conta como aprovado: o Python 3.12+ sai com código 5 e, em versões anteriores, o Orus detecta `Ran 0 tests` na saída. Testes são código arbitrário. Processos filhos não herdam variáveis `PYTHON*` e recebem `PYTHONDONTWRITEBYTECODE=1`.

Não promete paridade mínima completa com OpenCode nem instalação. Especialização é identidade/interface/instruções, não barreira infalível de permissões. Nenhum deploy, commit, push ou instalação é automático.

## Contrato de question

Exemplo de argumentos: `{"header":"Formato","question":"Qual saída deseja?","choices":[{"label":"JSON","description":"Estruturado"},{"label":"Texto"}]}`. Campos extras são recusados. Limites em caracteres: header e label 120; question 4000; description 500; resposta 8000; até 12 choices. Header, question e labels precisam de texto não vazio. Choices é opcional e texto livre está sempre disponível.

O modelo recebe `{answer, answered:true}` e, quando houver escolha reconhecida por número/rótulo, `selected`. O campo answer preserva a entrada digitada depois da limpeza de controles e segredos conhecidos; selected contém o rótulo sanitizado. `/cancel` e `/cancelar`: `{answer:"",answered:false,cancelled:true}`. Sem TTY, em ciclo ou EOF: `{answered:false,inputRequired:true,error:...}`; argumentos/respostas inválidos retornam erro explícito. Não há resposta padrão ou aprovação implícita. Respostas não aparecem no eco nem no histórico visual/edição da pergunta; auditoria persiste somente flags. A resposta ainda é dado da conversa enviado à API e pode constar de sessão opt-in.

O host verifica PARAR antes/depois e a cada cerca de 150 ms enquanto aguarda entrada. Ctrl+C encerra (130) sem nova rodada; EOF encerra a entrada, não o projeto. Não há seleção múltipla nem questionário com navegação entre perguntas nesta versão.


## Compatibilidade incremental de streaming 0.2.6

Campos opcionais null em delta.role/content/tool_calls, tool.id/type/function e function.name/arguments não adicionam fragmentos. Role assistant redundante antes do finish é idempotente; role diferente é inválida, e ao menos uma role assistant explícita segue obrigatória. ID/nome/argumentos continuam concatenados por índice: nenhum ID ou argumento é inventado. Deltas semanticamente não nulos após finish são inválidos, enquanto deltas totalmente null são neutros. Arrays não são funções válidas. Eventos SSE error com data são rejeitados antes da interpretação do JSON ou DONE. Metadados desconhecidos anteriores ao finish não são executados nem transformados em texto. Reasoning não é exibido/persistido pelo parser. Exige-se finish coerente e DONE delimitado; EOF nunca substitui conclusão.


## 0.2.16 — failover, skills e verificação de CSS/HTML

**Failover (`src/providers.mjs`).** `providers.json` aceita apenas `strategy` (`failover`|`round-robin`), `maxSwitches` (1–8, padrão 3), `cooldownSeconds` (5–3600, padrão 120) e `providers` (1–8). Cada provedor: `name` (`[A-Za-z0-9][A-Za-z0-9._-]{0,39}`, único), `baseUrl` (HTTPS, ou HTTP em localhost, sem credenciais/query), `model`, `apiKeyEnv` (nome de variável de ambiente) e `trainsOnData`. Qualquer campo com aspecto de chave é recusado. Classificação: `switch` = HTTP 429/500/502/503/504, `error.timeout`, `error.network`; `auth` = 401/403 (erro sem troca); o resto é fatal. Uma falha `switch` põe o provedor em pausa e refaz a chamada no próximo disponível; a troca só ocorre dentro de `completion()`, ou seja, antes de qualquer ferramenta do passo ser executada. Resposta parcial de streaming nunca troca.

**Auditoria.** `api_call` (`provider`, `model`, `switches`, `total_tokens`), `provider_switch` (`from`, `to`, `reason`, `cooldownSeconds`, `switches`) e, com failover, `request_summary`. Sem failover o log não ganha linhas novas.

**Skills (`src/skills.mjs`).** Descoberta em duas origens; frontmatter `name` (igual à pasta) e `description`; ferramenta `load_skill {name}` somente leitura, presente só com skills. Skills e comandos são texto não confiável.

**CSS/HTML (`src/web-check.mjs`).** Verificação estrutural em memória; resultado `{ok, status, output, errors, warnings, code}`; `ok:false` com `erro_de_estrutura` quando há qualquer erro.

**Retomada.** `runTask` anexa `error.messages` (histórico sem rodada de ferramentas incompleta); `/continuar` envia um pedido de retomada com esse histórico.
