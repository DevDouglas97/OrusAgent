# Plano de validação incremental 0.2.8

Plano/checklist, não declaração de execução: quando validado, usar Node 22.22.1 e `node --test`, sem dependências nem API externa. Manter regressões históricas e aplicar a matriz incremental 0.2.8 a seguir; registrar resultados verificados fora deste plano, sem presumir contagem ou aprovação.

Não se testa nem se promete rollback global: cada confirmação comita no máximo um arquivo. Testar token de continuação, revalidação, invalidação, avisos após commit, limites de memória e estado por arquivo conforme matriz 0.2.8 abaixo. Esta seção não atesta execução. A seção 0.2.7 e seguintes permanece histórica.

## Matriz incremental 0.2.8 — plano de patches em memória (a executar)

| Área | Cenário | Critério |
|---|---|---|
| Plano | `preview_patch` com alvos Add/Update válidos | `plan_id` estável; `file_statuses` de cada caminho inicialmente `pending`; nenhuma escrita. |
| Aplicação individual | Confirmar um caminho de plano com `apply_patch({preview_id,path})`, incluindo execução `--auto` | Confirmação manual obrigatória; token consumido; somente caminho escolhido comita; retorno `applied:true`, `changed:true`, status coerente, `complete`, `remaining_not_applied`, estados e `plan_id`. |
| Continuação | Alvos íntegros pendentes após commit | Retorna `next_preview_id`; próxima chamada usa-o como `preview_id`; plano mantém identidade e marca commit como `applied`. |
| Revalidação | Modificar alvo pendente ou já aplicado; validar antes e depois da aprovação | Revalida todos os alvos, inclusive aplicado via snapshot pós-commit; mudança externa invalida continuação. |
| Invalidação | Undo/redo, negação, stop, conflito, política deny/ask | Undo/redo ou conflito invalida; negação/stop/conflito não emitem continuação; política pode recusar antes de consumir token. |
| Tokens e sessões | Mais de quatro planos; encerrar/reabrir sessão | Máximo quatro tokens em memória; nenhum é restaurado por sessões. |
| Falha após commit | Injetar falha ao preparar continuação ou registrar histórico | Commit real não é revertido; primeira falha informa `continuation_warning`, token nulo; falha de histórico informa `history_warning`, sem token. |
| Sem falsa atomicidade | Crash/falha no curso de commits distintos e mudança externa concorrente | Estado é de commits individuais; nenhuma promessa de rollback, journal, locks ou fsync de diretórios; rollback não pode sobrescrever mudança externa. |
| Estado/undo | Completar ou interromper plano, undo/redo | Status descreve commits do plano, não monitoramento contínuo; undo/redo permanece individual. |
| Não regressão | Catálogo, TUI, streaming, sessões, plan/build, instruções, permissões/question/safety defaults | 15 ferramentas e os comportamentos existentes permanecem intactos. |

Não chamar API NVIDIA real, não ler credenciais, não usar Zino-HD. O modelo continua `nvidia/nemotron-3-ultra-550b-a55b`; teste real reservado ao coordenador.

# Plano de testes do Orus 0.2.5 — streaming / question / permissões/contexto / TUI / 13 ferramentas

**Status:** plano/checklist de validação; resultados executados e contagens finais devem ser lidos em `TESTES.txt`. Não declarar aqui contagem final. O plano inclui etapas futuras e não implica aprovação de API real, hardware ou systemd.

## Ambiente e limites

Runtime de validação informado: Node.js 22.22.1 em Linux; mocks somente, suíte local usa API HTTP simulada, fixtures e processos triviais. PREVIA-TUI.png é histórica da 0.2.1; TESTES-TERMINAL.txt registra cenários PTY reais da 0.2.4; TESTES-TERMINAL-0.2.3.txt preserva quatro cenários da 0.2.3 com API simulada; a evidência da 0.2.2 fica em TESTES-TERMINAL-0.2.2.txt. Não usar API real, hardware real ou systemd real nesta validação. Zino-HD não deve ser acessado, testado, instalado ou alterado. Serviços e sudo não configurados. Não afirmar compatibilidade CPU ou desempenho.

## Checklist

| Área | Verificação | Critério |
|---|---|---|
| TUI opt-in | `--tui`, `--tui-demo`, CLI sem flags, NO_COLOR e TERM=dumb. | Preto/dourado em TTY ANSI; fallback simples sem ANSI em pipes; demo sem API/arquivos; nenhum modo automático implícito. |
| TUI interativa | Entrada, PageUp/PageDown, resize, terminal estreito, Ctrl+C/Ctrl+D e sinais. | Texto editado preservado, histórico limitado, pergunta acessível e terminal restaurado; encerramento sem promessa de entrada pendente. |
| TUI/segurança | Confirmar uma ação com Enter vazio e com sim usando API simulada; texto remoto com OSC/ANSI; sanitizador com falha. | Vazio nega, sim autoriza; auditoria preservada, comandos de terminal removidos e conteúdo omitido se sanitização falhar. |
| Offline/identidade | `--help`, `--version`, `--about`, `--doctor`, `--tools` sem credenciais. | Sem chamada API; `--about` identifica programação padrão; JSON válido com 13 ferramentas normal e oito em read-only; doctor assinala config ausente. |
| Workflow plan/build | Alternar build/plan, chamada direta proibida, `--auto`, `/mode build`, combinação `--read-only`. | Plan bloqueia cinco ferramentas mesmo em chamada direta e auto; padrão build; read-only permanente; cabeçalho TUI acompanha modo. |
| Sessões | Default memória, `--sessions`, `--new-session`, `--resume UUID`, `--list-sessions`, comandos `/session`, `/new`, limites/permissões/raiz/contexto/falhas. | Sem persistência por padrão; nova nunca retoma latest; list offline read-only sem criação; arquivos 600/diretório 700, UUID/root, limite 1 MiB; contexto 180k falha pedindo /new; modos/permissões não persistem. |
| Init | `--init` offline e `/init`, projeto com/sem ORUS.md, confirmação inclusive auto, negação. | Sem API/shell/install, apenas listagem/project_info e até 20 nomes raiz/scripts; preview completo; existente intacto; negação sem arquivos. |
| Undo/redo | Confirmação manual com/sem `--auto`, ações elegíveis, conflitos/links, limites e estado por processo/sessão. | Somente write_file/replace_text/init da execução, até 100/4 MiB; conflito nega; criação undo remove só arquivo; não desfaz efeitos externos; backups persistem. |
| Aprovação | Escrita, substituição, shell, sintaxe e testes com confirmação/negação e sem TTY. | Manual `sim` requerido em cada uma das cinco; negação sem TTY; `--auto` aprova explicitamente as mesmas cinco, com registro. |
| Read-only | Inspecionar tools e tentar cada ação proibida, com e sem `--auto`. | Oito ferramentas (sete inspeções + question); escrita, shell, syntax e tests bloqueados. |
| Leitura/proteções | UTF-8, limite 128 KiB, traversal, fora da raiz, symlink/hardlink e `.orus`. | Limites/proteção dedicada aplicados; `.orus` não exposto; erros auditados. |
| Busca | Substring literal, maiúsculas, limites, profundidade, pastas excluídas e `.gitignore`. | Limites e exclusões respeitados; symlink/pastas omitidas não varridos; `.gitignore` customizado não é respeitado. |
| Prévia/edição | Ocorrência única/múltipla, aprovação, negação, backup e concorrência. | `preview_edit` diff simples `-`/`+` sem gravar/não aplicável; edição só autorizada, backup; documentar que TOCTOU/hostilidade não são eliminados. |
| Processos | Comando sucesso/falha/timeout/saída excessiva, `check_syntax` válido/inválido e extensões proibidas. | Limite 60 s/24 mil; processos exigem aprovação; syntax é `node --check`, sem executar arquivo-alvo, mas processo aprovado; shell não sandbox. |
| Ferramentas 0.1.2 | `project_info` com/sem package.json; testes explícitos permitidos, inválidos, 0/21, sucesso/falha, autorização. | Scripts não executados; `run_tests` somente 1–20 arquivos `.test.js/.mjs/.cjs`, via `node --test`, sem descoberta/instalação; aprovação requerida. |
| API simulada | Timeout, resposta acima de 2 MiB, ausência de credenciais, resposta válida e erro. | Limites documentados, sem retry automático e sem vazamento de credenciais; não chamar provedor real. |
| Daemon/estado/auditoria | Ciclo mínimo, arquivo de tarefa, recuperação de erro, estado, falha de auditoria, rate e PARAR. | mínimo 300 s; 1,6 s entre chamadas em auto/ciclo; API/tarefa/execução comum recuperável no ciclo seguinte; estado/auditoria inválido fail-closed; PARAR sai 0 e preserva arquivo; log JSONL sem dump ambiente, conteúdos limitados a 500 chars e saída comando aos últimos 2.000. Testes usam relógio/parada controlados, não aguardam ciclo real. |
| Observação opt-in | Lista vazia/inválida/válida mockada; validar argumentos fixos e relatório. | Só `--read-only --ciclo`; comandos systemctl/journalctl fixos via mocks, sem shell; no máximo 20 serviços e contexto limitado; oito ferramentas continuam expostas; sem sudo/mutação. Não executar systemd/journal reais. |
| Incompatibilidade ciclo | Tentar ciclo com sessions/plan/init. | Rejeitar combinações; contexto por ciclo e salvaguardas host observer preservados. |
| Empacotamento | ZIP/pasta raiz `orus/`, manuais, playground e `npm test` sem instalar dependências. | Playground inclui `playground/src/soma.mjs` e `playground/test/soma.test.mjs`; documentar resultados finais em `TESTES.txt`. |

## Matriz de cenários da 0.2.3 (histórico)

## Matriz incremental da 0.2.4

| Área | Cenário | Critério |
|---|---|---|
| Question | Header/pergunta/choices opcionais, até 12 choices, número/label/texto e cancelamento `/cancel`/`/cancelar`; uma questão por vez. | Retorno para API; sem múltipla seleção; não confere autorização. `ask` mantém confirmação manual separada e `deny` prevalece. |
| Question sem interação | Não-TTY e `--ciclo` com TTY. | Não-TTY retorna `inputRequired` sem esperar; em ciclo entrada desativada mesmo em TTY. |
| Privacidade question | Inspecionar logs e sessão opt-in com conteúdo sanitizado. | Logs apenas metadados, sem texto de pergunta/resposta; sessão pode armazenar conteúdo sanitizado, com ressalva de redação não infalível e sem uso para credenciais. |
| Catálogo | Catálogo normal e read-only após adicionar question. | 13 total; question no fim; 12 schemas existentes preservados; read-only tem 8 (sete inspeções + question). |

| Área | Cenário | Critério |
|---|---|---|
| JSON política | JSON/version inválidos, `allow`, nome desconhecido, `*` e específica. | Falha fechada; específica prevalece; sem regra mantém default. |
| Política opt-in/snapshot | Sem `--permissions`, caminho relativo e mudança do arquivo após startup/entre sessões. | Sem auto-load da política; caminho relativo ao projeto; snapshot não recarrega. |
| Contexto padrão | Inicialização sem flag e com `--no-project-context`. | Contexto carrega automaticamente por padrão; flag desliga apenas auto-load. |
| Interface offline | `--permissions-check`/`--tools` sem API/.orus; `/permissions` sem API, dentro de execução com logs já ativos. | JSON efetivo; denies ocultos; execução offline. |
| Enforcement | Chamada direta deny; ask em inspeção, auto, TTY sim/não/sem TTY; plan/read-only/PARAR; undo/redo. | deny bloqueia; ask sempre confirma, sem TTY nega; guardas preservadas; undo/redo bloqueado se escrita deny. |
| Contexto raiz | ORUS.md/AGENTS.md ausentes/ambos, ordem, cada pedido/ciclo/resume, disable e `/context`. | Somente raiz; ordem; sem precedência; só ENOENT ignorado; metadados sem corpo. |
| Validação contexto | symlink/hardlink, binário, UTF-8 inválido, limites 32 KiB/48 KiB, erro/deny/ask recusado. | Falha; sem chamada API após erro/negação; limites em bytes. |
| Privacidade | User efêmero, histórico, repetição do modelo, leitura explícita, tentativa de alterar política e referências/glob/URL. | Não system/não salvo automaticamente; leitura explícita pode persistir; política imutável; mecanismos não suportados. |
| Limites | deny read_file e outras leituras; execução arbitrária; host observer/estado/relatórios/sessões. | Documentar ausência de sandbox e que host não está sob política. |

## Matriz incremental 0.2.5 — streaming (testes a executar)

| Área | Cenário de mock/integrado | Critério |
|---|---|---|
| CLI e flags | Mock HTTP local; `--stream` sem flag, `--no-stream`, ambas em ordens opostas; verificar payload e rota. | Padrão JSON não-stream; `--stream` envia `stream:true`; `--no-stream` mantém JSON legado; última flag vence. Sem chamadas a API real. |
| Parser SSE | Fragmentar UTF-8 em limites de bytes, usar CRLF, múltiplas linhas `data:`, blocos vazios e `[DONE]`. | Eventos remontados corretamente sem corrupção, inclusive conteúdo UTF-8; limites reconhecidos e sem aceitar conclusão sem marcador. |
| Fechamento e limites | Mock para `finish_reason` stop/tool_calls e ausência, error, length, filter; stream sem DONE, >2 MiB, timeout total 120 s. | Sucesso somente em stop/tool_calls mais DONE; erro/incompleto excedendo limite ou timeout falha sem execução de tools; timeout é total. |
| Chamadas de ferramenta por rodada | Argumentos parciais distribuídos entre chunks, múltiplas tools até 16; argumentos malformados e rodada incompleta. | Acumular e validar todas antes de executar qualquer uma; falha em uma chamada impede execução de todas; limite 16 aplicado. |
| Segurança da execução | Em mock, stream de tool_calls completa/incompleta/erro/length/filter; monitorar efeito observável em fixture sem executar código externo. | Nenhuma tool roda com resposta parcial, inválida ou terminal não aceito. Em sucesso completo, roteamento respeita as salvaguardas existentes; cenários de permissão/aprovação mantêm comportamento. |
| Prévia e persistência | Simular chunks visíveis seguidos de erro; observar UI/histórico e sessão opt-in. | Texto parcial não é confirmação; erro não persiste prévia/conversa incompleta. Não desfaz efeitos já autorizados em rodadas completas anteriores. |
| Fallback passivo | `stream:true` respondido com `Content-Type: application/json`; JSON inválido/outro content-type. | JSON válido aceito na mesma resposta sem progresso parcial; inválido falha; não iniciar nova requisição nem retry. |
| Rede/cancelamento | Reset de socket, erro HTTP, Ctrl+C/sinais durante request, criar `.orus/PARAR` durante request; controlar polling em mock. | Sem retry/fallback de rede; cancelamento aborta request; Ctrl+C envia sinais; PARAR detectado em polling de 200 ms e aborta. |
| TUI/CLI e redaction | Mock com pedaços suspeitos/secrets conhecidos, fragmentados entre chunks; teste regressivo TUI preta/dourada e CLI. | Redação incremental conservadora não vaza padrões reconhecidos (pode reter até conclusão); registrar explicitamente que desconhecidos são melhor esforço; sem mudanças de tema, catálogo ou aprovações. |
| Não-regressão | `--no-stream` em cenários existentes e mock sem ferramenta; verificar permissões, `--read-only`, plan, PARAR e as 13 ferramentas. | JSON legado mantém contrato existente; políticas e catálogo preservados; caminho sem tool não executa ferramentas. |

Executar com API HTTP simulada local e mocks/instrumentação; não usar credenciais, API ou hardware reais. Cenários acima são plano, não declaração de execução ou resultado. Sem testes de Zino/hardware, API real, Responses API, Anthropic/Gemini nativos, reasoning events ou streaming multimodal/áudio. Uso de tokens só pode ser verificado quando o provedor mock o fornecer; não implementar/esperar auto-downgrade.

## Evidências e validação futura

Nesta entrega, testes com streams TTY simulados integram `npm test`. `PREVIA-TUI.png` é histórica da 0.2.1. O smoke PTY histórico da 0.2.3 está em `TESTES-TERMINAL-0.2.3.txt`; a validação atual está em `TESTES-TERMINAL.txt`: 16 cenários SSE em CLI/TUI (prévia antes de DONE, aprovação/negação manual, truncamento, erro, PARAR, Ctrl+C e sessão incompleta), 18 regressões question e quatro de permissões ask + --auto. Os mesmos cenários são repetidos no ZIP extraído. Resultados anteriores ficam em `TESTES-TERMINAL-0.2.2.txt` e `TESTES-TERMINAL-0.2.1.txt`. Contagens finais e saída completa em `TESTES.txt`; não declarar contagens/resultados não verificados. Esses auxiliares não são dependências do pacote Orus.

Qualquer validação futura em sistema/provedor requer autorização explícita, cópia descartável, aprovação de custos e revisão das permissões. API real, Zino hardware, permissões reais de journal, unidade systemd/journal, Windows/macOS, performance, multi-processo e corridas hostis permanecem não testados. Não configurar nem presumir serviços; `servicos.txt` segue vazio/pendente, sem sudo. Não tocar Zino-HD. Usar `TESTES.txt` para runtime, contagens e resultados finais, inclusive desvios.


## Regressão 0.2.6 — NIM-compatible (somente mocks)

Executar `node --test` com Node 22.22.1. Novos arquivos: `test/nim-streaming.test.mjs` e `test/nim-streaming-integration.test.mjs`. Verificar campos opcionais null, role assistant repetida, dados neutros pós-finish, erro tipado SSE, montagem por índice com metadados null, divisão em todos os limites de bytes e todos os truncamentos antes de DONE. Confirmar zero execuções em erro/truncamento/segunda chamada inválida, execução somente após DONE e ausência de retry. Fixtures sintéticas não certificam o endpoint real. Repetir suíte completa e smoke PTY CLI/TUI no ZIP extraído; conferir CRC, SHA256SUMS, versão, catálogos e permissões.


## Regressões da 0.2.10

Comparar envelopes com/sem LF final, preservar bytes do corpo e rejeitar whitespace externo, CRLF, controles, cercas, prosa, escapes literais e marcadores malformados. Verificar erro sem eco de conteúdo e exemplos parseáveis. Rodar integração SSE simulada de recusa/correção explícita, prévia sem escrita, aprovação manual e auditoria sem corpo. Executar cenário de três arquivos e cinco testes de carrinho para os dois campos e as duas terminações. PTY real cobre sete cenários por campo/terminação, total 28. Repetir suíte e PTY após extrair ZIP, conferir CRC/SHA-256, versão 0.2.10 e catálogo 15/9. Teste API real fica separado com coordenador, somente em dados descartáveis; Zino-HD intocado.


## Revisão 0.2.12: retry opt-in

As tabelas anteriores descrevem as versões históricas. Na 0.2.12, o padrão continua sendo uma única chamada. Validar o opt-in `--api-attempts 2|3`, HTTP elegíveis (429/502/503/504), limite total, backoff, cancelamento durante a espera e timeout global. Confirmar que transporte ambíguo, stream parcial, JSON inválido e ferramentas não são reenviados. Conferir que opções inválidas falham antes da API. A suíte local não conta como tarefa real da Fase 1.
