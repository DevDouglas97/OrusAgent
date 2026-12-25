# Changelog

## 0.2.21 — correção de empacotamento (2026-12-24, sem mudança de código do agente)

- **`deploy/instalar.sh` garante leitura do código pelo usuário `orus`** (`chmod -R a+rX,go-w` após o `cp -a`). Antes só removia escrita de grupo/outros, e como os arquivos do zip vêm com modo 0660, o serviço morria com `EACCES` ao carregar `src/resume.mjs` na instalação real no Zino-HD. Escrita continua só do root. Quem já instalou resolve com `sudo chmod -R a+rX,go-w /opt/orus`, sem reinstalar.
## 0.2.21 — bônus: mapa do projeto sem gastar token

- **`/mapa` e `--mapa` (`src/mapa.mjs`, novo).** Análise 100% determinística e offline do projeto: nenhuma chamada de API, nenhuma chave necessária, nenhum token gasto. Relatório em Markdown com estrutura por linguagem, pontos de entrada prováveis, maiores arquivos, dependências declaradas × imports encontrados (faltantes e pacotes nativos, reusando `verify.mjs`), código sem teste correspondente provável, TODO/FIXME, alertas de segredo literal (só arquivo/linha, nunca o valor) e sugestão de por onde começar a ler.
- **Salvar é explícito.** `/mapa --salvar` grava `ORUS-MAPA.md` pela ferramenta de escrita com aprovação manual; `--mapa-salvar` na CLI grava direto (a flag é a confirmação) recusando symlink no destino. Em plan/`--read-only` o mapa só é exibido, nunca gravado.
- **Limites estritos.** Varredura com tetos de 2.000 entradas, profundidade 12, leitura de até 128 KiB por arquivo e 4 MiB no total; `.env`, `.ssh`, credenciais, symlinks e `node_modules` são pulados, como nas ferramentas de leitura.
- Testes novos: `test/mapa-0.2.21.test.mjs` (2), incluindo `--mapa` sem chave de API e garantia de que nenhum segredo aparece no relatório. Zero dependências; ferramentas continuam 15.
- Limites: correspondência código×teste é por nome de arquivo (heurística); imports são extraídos por regex, como na verificação do host.

## 0.2.20 — consolidação: /especificar e diff colorido

- **`/especificar [--salvar] <pedido>` (`src/spec.mjs`, novo).** Gera especificação em Markdown por etapas (entender, reproduzir/confirmar, menor passo, verificar, relatar) com critérios de aceite, fora de escopo e riscos, de forma 100% determinística e offline: nenhuma chamada de API, nenhum token gasto. O desenho escolhido foi template local em vez de pedir ao modelo, para funcionar sem chave/cota e ser reproduzível; o modelo depois executa uma etapa por vez citando os critérios. `--salvar` grava `ESPECIFICACAO-TAREFA.md` pela ferramenta de escrita normal, com aprovação manual; em plan/`--read-only` só exibe.
- **Prévia de diff com cores no TUI.** Linhas de adição em verde, remoção em vermelho e cabeçalho de hunk em azul na área do histórico/prévia; `NO_COLOR`/`TERM=dumb` continuam sem TUI colorida (CLI simples), como antes.
- **README atualizado** com o resumo das 0.2.17–0.2.20.
- Testes novos: `test/consolidacao-0.2.20.test.mjs` (2). Zero dependências; ferramentas continuam 15 (9 em somente leitura).
- Fora de escopo, de propósito: pesquisa web (continua não implementada), verificação de novas linguagens além de JS/Python/CSS/HTML e qualquer dependência npm.

## 0.2.19 — pegada no Zino-HD (Fase 3)

- **Daemon oneshot + timer.** Nova flag `--uma-vez` (com `--ciclo`, executa um único ciclo e sai). As units `orus-observa` e `orus-melhorias` viram `Type=oneshot` com `.timer` próprio (`OnUnitActiveSec`, `Persistent=yes`, `RandomizedDelaySec`): sem processo Node residente entre ciclos. Teto de heap (`--max-old-space-size=256` observa, `384` melhorias), `MemoryHigh=512M`, `Nice=10`, `IOSchedulingClass=best-effort` e `UV_THREADPOOL_SIZE=2`. Ative os timers, não os services.
- **Subprocessos sob controle.** Semáforo de 1 subprocesso por vez por runner, `node --test --test-concurrency=1`, timeout de `check_syntax` reduzido para 15 s, abort/PARAR mata o grupo de processos (antes esperava até 60 s) e saída com cauda em bytes, sem custo quadrático em flood de stdout.
- **Ambiente filho por allowlist.** Shell/testes/sintaxe recebem só `PATH, HOME, LANG, LC_*, TZ, TMPDIR, TERM, USER, LOGNAME, SHELL` (+ `NO_COLOR`, `PYTHONDONTWRITEBYTECODE`). `SSH_AUTH_SOCK`, `DATABASE_URL`, cookies e chaves não vazam mais por esquecimento de denylist.
- **Disco com teto.** Backups ganham tag do arquivo de origem e poda automática (últimos 20 por arquivo, teto global de 500 arquivos/50 MiB, sem seguir symlink). Auditoria registra conteúdo como metadados (tamanho + SHA-256), nunca o corpo; `acoes.jsonl` rotaciona em 5 MiB × 3 e só faz `fsync` em registros com aprovação. Relatórios mantêm os 200 mais recentes.
- **TUI sem redesenho quadrático no streaming.** Redraw de streaming/status com throttle de 75 ms (~13 quadros/s); quadro final continua imediato ao fim do stream e em escritas/perguntas.
- **Busca e leitura econômicas.** `search_text` pula `.venv`, `venv`, `__pycache__`, `target`, `.next`, `.terraform` e extensões binárias, e faz lowercase uma vez por arquivo. `read_lines` lê em streaming e para na linha final, funcionando em arquivo maior que 128 KiB sem carregá-lo. `list_files` itera com `opendir` parando em 300 entradas.
- **Segurança consistente.** Denylist de leitura ampliada (`.git-credentials`, `.htpasswd`, `secrets.*`, `auth.json`, `terraform.tfstate`, `*.kdbx`, `*.ovpn`, `*.tfvars`). `check_syntax` de CSS/HTML (análise em memória, sem processo) funciona em plan/`--read-only` sem aprovação; JS/Python continuam gated. O catálogo somente leitura continua com 9 ferramentas; a exceção vale na execução direta/host.
- Testes novos: `test/zino-0.2.19.test.mjs` (7); contagens de catálogo read-only atualizadas nos testes antigos. Zero dependências.
- Limites honestos: a sanitização do streaming ainda reprocessa o acumulado retido (o throttle é do TUI, não do sanitizador); escrita direta continua por pathname com as checagens existentes (o caminho atômico ancorado continua sendo o do patch); a falha de permissão 0751×0750 vista como root não se reproduz como usuário comum (suíte verde não-root), então nenhum código foi alterado por ela.

## 0.2.18 — contexto, cota e provedores (Fase 2)

- **Compactação determinística do histórico (`src/context.mjs`, novo).** Ao passar de 60% do limite local, resultados antigos de ferramentas viram stub curto (arquivo, status, SHA-256, bytes omitidos), mantendo as últimas 4 mensagens de ferramenta e o pareamento chamada/resposta. Sem gastar chamada de modelo para resumir. O tamanho do histórico é estimado por contador de caracteres, sem `JSON.stringify` completo a cada rodada.
- **Deduplicação de leituras.** `read_file`, `read_lines`, `search_text`, `list_files`, `find_files`, `load_skill` e `project_info` repetidos com os mesmos argumentos, sem escrita desde então, retornam stub `unchanged` com hash. Qualquer escrita invalida o cache.
- **Tetos de resultado.** Cada mensagem de ferramenta é limitada a ~20 mil caracteres (início+cauda com marcador e orientação de usar `read_lines`/`search_text`) e a soma da rodada a ~48 mil.
- **Orçamento de tokens (`--token-budget N`, padrão 150000, 0 desativa).** A 80% o host injeta aviso para concluir/verificar; ao atingir o orçamento, nenhuma requisição adicional sai e o pedido encerra com evidência e histórico válido para `/continuar`. O resumo por pedido separa tokens de prompt e de resposta.
- **Reserva de rodadas para verificação.** O modelo é avisado de quantas rodadas restam; nas últimas 3, havendo escrita com testes/sintaxe desatualizados, só ferramentas de leitura/verificação são oferecidas.
- **Freio genérico de erros repetidos.** Mesmo erro da mesma ferramenta: 2ª ocorrência volta com dica, 3ª (ou 4 erros consecutivos) interrompe com evidência em vez de gastar rodadas e cota.
- **Failover em 401/403.** Erro de autenticação agora troca de provedor com pausa longa de 1800 s e registro distinto de configuração; se todos recusarem a chave, para com mensagem de configuração sem girar a lista. Streaming parcial continua sem troca.
- **Retry-After, backoff e cooldown persistente.** O header `Retry-After` do 429 é respeitado (teto de 3600 s), falhas repetidas do mesmo provedor dobram a pausa (120→240→480 s…) e os cooldowns são persistidos em `.orus/estado.json`, sobrevivendo a reinício.
- **Cota honesta.** `--quota` conta tentativas (incluindo trocas de provedor), não só requisições concluídas.
- Testes novos: `test/contexto-0.2.18.test.mjs` (8); teste antigo de 401/403 atualizado para o novo comportamento. Zero dependências; ferramentas continuam 15.
- Limites: o orçamento usa o `usage` reportado pelo provedor (provedor que não reporta não é contado); a compactação pode omitir conteúdo que o modelo precisaria reler; cooldown persistido é por projeto e best-effort.

## 0.2.17 — verificar antes de declarar pronto (Fase 1)

- **Verificação do host (`src/verify.mjs`, novo).** Checagem determinística, sem executar código do projeto: imports/`require` conferidos contra o `package.json` (todas as seções de dependências e builtins do Node), alerta de pacote nativo que compila binário (risco no Zino-HD sem AVX) com alternativa em JavaScript puro quando existe (ex.: bcrypt → bcryptjs) e varredura de segredo literal (senha/chave fixa) mostrando só tipo e linha, nunca o valor.
- **Alertas antes da aprovação.** `write_file`, `replace_text`, `preview_patch` e a confirmação de `apply_patch` mostram o bloco "ALERTAS DO HOST"; o resultado da ferramenta carrega `warnings`. Alerta não bloqueia a escrita: informa a aprovação manual.
- **`node --check` automático do host** após escrita confirmada de `.js/.mjs/.cjs` (escrita direta, patch aplicado e undo/redo), com timeout de 15 s; resultado em `verification.syntax`. Não roda a suíte do projeto automaticamente (executar código continua exigindo aprovação via `run_tests`).
- **Evidência honesta.** O registro local conta alertas do host e verificações; se a sintaxe estiver falhando no estado atual ao fim do pedido, o pedido termina incompleto e a narrativa do modelo é substituída por aviso do host. Escrita confirmada ≠ sintaxe verificada ≠ testes aprovados ≠ tarefa concluída.
- **Rota de recuperação do patch por tipo de recusa.** Erro de formato (linha sem prefixo, envelope inválido etc.) libera `replace_text`/`write_file`; na 2ª recusa de formato no pedido, `preview_patch` é bloqueado com orientação de edição pontual. Erro de conflito mantém a rota anterior (reler e nova prévia, escrita direta bloqueada). Fingerprint de patch idêntico e limites de 3/5 recusas continuam valendo.
- **Retomada econômica (`src/resume.mjs`, novo).** `/continuar` compacta o histórico (corpos antigos de ferramentas viram stub curto, pareamento preservado) e injeta resumo de evidência do host: arquivos já gravados, pendentes, testes/sintaxe e recusas por tipo, com instrução de reler antes de reeditar e não reaplicar o que já foi gravado. `/new` limpa a evidência guardada.
- Testes novos: `test/verify-0.2.17.test.mjs` (9). Ferramentas continuam 15 (9 em `--read-only`); zero dependências.
- Limites: a extração de imports é por regex conservadora (pode alertar import em comentário/string e não resolve imports dinâmicos com variável); a varredura de segredos é heurística e não substitui revisão; `node --check` valida sintaxe, não comportamento.

## 0.2.16 — failover entre provedores, skills e verificação de CSS/HTML

- **Failover entre provedores (`--providers ARQUIVO`, `src/providers.mjs`).** O JSON lista provedores com `name`, `baseUrl`, `model`, `apiKeyEnv` (o *nome* da variável com a chave; chaves dentro do arquivo são recusadas) e `trainsOnData` (`yes`, `no` ou `unknown`). Estratégia `failover` (usa o primeiro até falhar; padrão) ou `round-robin`. Troca somente em HTTP 429, 500, 502, 503, 504, tempo limite e erro de conexão; 401/403 não trocam e só avisam. A chamada é refeita no próximo provedor com o mesmo histórico, e a troca só acontece antes de qualquer ferramenta ser executada (uma escrita ou comando nunca é repetido). Provedor com problema fica em pausa (`cooldownSeconds`, padrão 120 s); `maxSwitches` limita as trocas por pedido (padrão 3); depois disso o pedido para com mensagem clara. Se o texto de uma resposta em streaming já começou a aparecer, não há troca.
- Auditoria e tela: cada chamada grava `api_call` (provedor, modelo, tokens) e cada troca grava `provider_switch` em `acoes.jsonl`; o TUI/CLI avisa a troca e o provedor ativo. Provedor sem variável de chave é ignorado com aviso. `trainsOnData: yes` mostra um aviso na primeira vez que o provedor é usado. `/provedores` mostra estado e pausas; `--doctor` lista os provedores sem exibir chaves.
- **Erros da API mais claros:** "Resposta incompatível com Chat Completions" agora diz o que faltou (content nulo sem `tool_calls`, papel errado, `choices` vazio, objeto de erro dentro de HTTP 200) e mostra o `finish_reason`.
- **`--retry-500`:** inclui HTTP 500 no retry de `--api-attempts` (opt-in; por padrão 500 continua sem repetição).
- **`--quota N`:** contador de requisições por minuto deste processo; avisa uma vez ao chegar a 80% de N, antes do 429.
- **Retomar tarefa interrompida:** quando um pedido para por 429, 500, limite de rodadas ou de prévias, o progresso (sem a última rodada de ferramentas incompleta) é mantido na conversa e, com `--sessions`, na sessão. `/continuar` retoma de onde parou.
- **Resumo por pedido:** ao final de cada pedido, uma linha com requisições à API, leituras, prévias, escritas, verificações, tokens, trocas e provedores usados.
- **`check_syntax` para `.css`, `.html` e `.htm`** (`src/web-check.mjs`): verificação estrutural em memória (chaves, parênteses, aspas, comentários, `;` faltando entre declarações, tags sem fechar, `id` repetido, CSS dentro de `<style>`). Não valida propriedades nem aparência. Continua passando pela aprovação habitual.
- **Prompt:** orienta `replace_text` para mudanças pequenas e patch para mudanças grandes, descreve o prefixo `+`/`-`/espaço e manda rodar `check_syntax` após editar CSS/HTML. O erro de hunk sem prefixo informa a linha do patch, o arquivo e o formato esperado.
- **Skills e comandos em Markdown (`src/skills.mjs`):** `SKILL.md` em `~/.orus/skills/<nome>/` (pessoal) e `<projeto>/skills/<nome>/` (projeto); comandos em `~/.orus/comandos/<nome>.md` e `<projeto>/comandos/<nome>.md`, usados como `/nome argumentos` (`$ARGUMENTS`). Só nome e descrição entram no prompt; o conteúdo vem sob demanda pela nova ferramenta somente leitura `load_skill`, que só existe quando há skills (sem skills continuam 15 ferramentas, 9 em `--read-only`). Skills nunca concedem permissões. Limites: 20 por origem, arquivo de até 32 KiB, conteúdo de até 16 KiB, catálogo de até 4000 caracteres, sem links simbólicos. As do projeto exigem confirmação interativa (ignoradas em `--auto`, `--ciclo` e sem terminal); a pessoal vence em conflito de nome. `--no-skills` desativa.
- Testes novos: `test/failover-0.2.16.test.mjs` (12) e `test/recursos-0.2.16.test.mjs` (11). Suíte completa: 500 testes, sem falhas, executada como usuário comum.
- Limites: o failover não coordena outras instâncias nem garante a cota real do provedor; `trainsOnData` é uma marca declarada por você, não verificada; o contador de cota só vê este processo.

## 0.2.15 — suporte a Python e o olho de Orus no TUI

- **Python em `check_syntax`:** aceita `.py`. Roda `python3 -I -B -c` com `compile()` do arquivo aprovado; não executa o código nem grava bytecode. Erros saem em uma linha (`SyntaxError: ... (linha N, coluna M)`), inclusive os de compilação como `return` fora de função.
- **Python em `run_tests`:** aceita `test_*.py` e `*_test.py` (1 a 20 caminhos, sem repetição) e roda `python3 -B -m unittest -v` com nomes de módulo derivados do caminho. Cada pasta e arquivo precisa ser identificador ASCII, o que impede que nomes se pareçam com opções ou padrões do unittest. Não mistura JavaScript e Python na mesma chamada. Arquivo sem testes conta como falha: o Python 3.12+ sai com código 5 e, em versões anteriores (código 0), o Orus detecta `Ran 0 tests` na saída.
- `python3` ausente do PATH resulta em `status: python_indisponivel` e `ok: false`, nunca em "aprovado".
- `src/process.mjs`: variáveis `PYTHON*` herdadas são removidas e `PYTHONDONTWRITEBYTECODE=1` é definido para os processos filhos.
- Prompt do sistema e descrições das ferramentas informam o suporte a Python e deixam claro que não há verificação dedicada para outras linguagens. Ferramentas continuam 15, com os mesmos nomes e a mesma aprovação.
- `project_info` reconhece também `requirements.txt`, `setup.py`, `setup.cfg`, `pytest.ini`, `tox.ini`, `Pipfile`, `poetry.lock` e `uv.lock`.
- **O olho de Orus (`src/eye.mjs`):** pixel art 11x5 desenhada com cores de fundo ANSI de 256 cores, sem depender de fonte ou locale. Aparece no canto superior direito do cabeçalho do TUI com ao menos 64 colunas e 14 linhas. Estados: ocioso (pisca no fim de um ciclo de cerca de 6 s), pensando (íris varre três posições), ferramenta (íris amarela), aprovação (laranja) e erro (vermelha). O estado é inferido do texto do status, ou informado em `setStatus(texto, estado)` e `setEye(estado)`.
- A animação repinta só as cinco linhas do olho (ESC 7 / ESC 8 preservam cursor e atributos, então prompt e perguntas sensíveis não são afetados). O temporizador usa `unref()` e é encerrado ao fechar o TUI. `ORUS_NO_EYE=1` remove o olho; `ORUS_NO_ANIMATION=1` o deixa parado. Em terminais menores aparece a miniatura `(o)` na linha de status.
- `--tui-demo` agora percorre os estados do olho a cada 3 s.
- Testes novos: `test/python-0.2.15.test.mjs` (15) e `test/eye-0.2.15.test.mjs` (13). Suíte completa: 477 testes, sem falhas, executada como usuário comum.
- Limites: o olho é decorativo e não altera aprovações; a verificação Python usa só a biblioteca padrão (sem pytest); o ciclo de observação do homelab continua só com ferramentas de leitura.

## 0.2.14 — checagens homelab, alertas deterministas e sanitizador operacional

- **Sanitizador operacional** (`redact.operational`, `runtime.sanitizeOperational`): usado no ORUS.md, `/init`, `/context` e contexto do projeto. Mantém identificadores como `token`/`targetToken` e argumentos JSON, mas continua removendo segredos conhecidos e credenciais Bearer. Teste de regressão `test/redaction-operational.test.mjs` incluído.
- **`--verificar-homelab`** (offline, sem API e sem criar `.orus`): checa uid, Node 22+, grupo `systemd-journal`, permissões de `/etc/orus/orus.env`, se `ORUS_API_KEY` está preenchida (só o tamanho é mostrado), `ORUS_MODEL`, `servicos.txt` e units instaladas. Sai com código 1 se houver FALHA.
- **`--relatorios [--limite N]`** (offline): lista os relatórios mais recentes e os alertas registrados no log.
- **Alertas deterministas no ciclo** (`src/homelab.mjs`): serviço não `active`, `Result` diferente de `success`, falha de `systemctl` ou de `journalctl` geram registro `alert` no `acoes.jsonl`. Não dependem do modelo.
- **Seção "Dados do host" no relatório**: tabela com ActiveState, SubState, Result e número de linhas de journal, gerada pelo código. Vale mais que a narrativa do modelo.
- Recusa de root, data UTC real e método de coleta no contexto do ciclo (herdados da 0.2.13).

## 0.2.13 — endurecimento para homelab e correção de redação

- **Correção:** a redação de segredos tratava como credencial qualquer valor de variável de ambiente cujo nome contivesse KEY, TOKEN, SECRET etc., inclusive valores curtos (por exemplo `KEYTIMEOUT=1` ou `MAX_THINKING_TOKENS`). Com isso, "1" era trocado por `[REDACTED]` em toda saída, corrompendo versão (`0.2.[REDACTED]2`), IDs de sessão e causando falha "sanitize não pode alterar id ou root". Agora só valores com 8 ou mais caracteres entram na redação (`usableSecrets`, também no stream).
- `--auto` e `--ciclo` recusam rodar como root (`assertNotRoot`). `--doctor` mostra uid, executável do Node e aviso se for root.
- Contexto do ciclo em `src/cycle-context.mjs`: inclui a data/hora UTC real do host (o modelo inventava datas) e o método real de coleta do journal (o modelo descrevia um filtro de prioridade inexistente).
- Deploy: `orus.service` substituído por `orus-observa.service` (read-only, 1800 s) e `orus-melhorias.service` (`--auto`, 3600 s), com caminhos literais e endurecimento adicional (`MemoryMax`, `PrivateDevices`, `RestrictAddressFamilies` etc.). `deploy/instalar.sh` prepara usuário, diretórios e units sem ativar nada; `deploy/LEIA-ME.md` descreve instalação, parada e onde ver resultados.
- Testes novos em `test/refinamento-0.2.13.test.mjs`. 15 ferramentas e seus schemas inalterados.

## 0.2.12 — retry limitado e cancelamento
- Módulo de retry com backoff exponencial limitado, validação de opções e cancelamento de operação/espera via AbortSignal. Operações devem cooperar com o sinal para interromper seu trabalho interno.
- API mantém uma tentativa por padrão. `--api-attempts 2|3` habilita reenvio somente em HTTP 429/502/503/504, antes da leitura da resposta, com timeout global e sem repetir erros de transporte, streaming parcial ou ferramentas.
- Backoff inicial de 1,6 s; no máximo duas esperas (1,6 s e 3,2 s). Retry-After não é interpretado; idempotência/cobrança única não são garantidas pelo provedor.
- Fase 1 permanece aberta. A integração local não encerra a tarefa real 4/20 nem substitui o exercício multifarquivo com README e modelo selecionado. Fase 2 não iniciada; Zino-HD intocado.


## 0.2.11 — recuperação de patch limitada e registro factual

- Bloqueio no host de patch idêntico previamente recusado, incluindo troca do alias textual. Limite de três prévias recusadas consecutivas ou cinco por pedido, sem executar ferramentas restantes após a interrupção.
- Após recusa, escrita direta e shell ficam bloqueados no pedido. Leituras e nova prévia são permitidas; apply_patch volta somente após prévia válida e segue exigindo aprovação manual individual. Testes/sintaxe aguardam prévia válida e autorização normal.
- Diagnósticos fixos de contexto ausente/ambíguo e hunks sobrepostos/fora de ordem, com instruções de releitura literal, sem normalização nem reparo automático.
- Registro factual anexado às respostas e erros: arquivos escritos, pendências observadas, resultados de todos os testes por alvo e desatualização após escrita/shell. Falhas de auditoria pós-commit são fatais para o pedido e preservam a evidência de escrita.
- Recuperação pendente gera status incomplete, suprime narrativa final confirmada e resulta em erro no CLI avulso. modelText guarda a narrativa não certificada; text e histórico final recebem o registro do host. reported não certifica conclusão.
- Correção local de compatibilidade do readline Node 24: histórico de entrada desativado desde a criação, sem atribuir a historySize somente leitura. Histórico visual saneado preservado.
- Catálogo e schemas das 15 ferramentas preservados. Sem API real ou acesso ao Zino-HD. Fase 1 continua aberta; fase 2 não iniciada. Detalhes em [FASE1-0.2.11.md](FASE1-0.2.11.md).

## 0.2.10 — envelope compatível e diagnóstico de patch

- Aceita `*** End Patch` com ou sem um LF final; não faz trim, unescape, normalização CRLF, extração de Markdown ou reparo do corpo. LF real continua obrigatório entre linhas.
- Erro de envelope inclui flags fixas de início/final e ocorrência de barra+n literal, sem ecoar nomes ou corpo. Orienta o modelo a corrigir o texto e gerar nova prévia, sem contornar a revisão.
- Exemplos Add/Update completos na descrição de `preview_patch` e exemplo Update no prompt. Preserva tipos, campos, alias, exclusividade e 14 schemas não afetados.
- Mantém aprovação manual por arquivo, continuação de uso único, snapshots, política, escritor atômico, streaming e TUI preta/dourada.
- A ausência de LF é uma incompatibilidade reproduzida, não causa confirmada da falha NVIDIA anterior. Nenhuma API real ou credencial foi usada nesta etapa; reteste com o coordenador. Zino-HD intocado. Detalhes em [PATCHES-0.2.10.md](PATCHES-0.2.10.md).

## 0.2.9 — compatibilidade do argumento de preview_patch

- `preview_patch` aceita exatamente um campo string: `{patch: string}` canônico ou `{patch_bytes: string}` como alias textual; rejeita ambos/ausentes, valores não string e campos desconhecidos. O alias não aceita formato binário ou numérico anterior; parser estrito Add/Update inalterado.
- Mantém 15 ferramentas e aprovação manual por arquivo inclusive em `--auto`; snapshots, revalidação, estados parciais e continuação permanecem inalterados.
- Rejeita nomes de campo JSON de topo duplicados em chamadas `preview_patch`, inclusive escapes equivalentes, antes de executar a rodada. Schema com `oneOf`, campos descritos e instruções explícitas ao modelo.
- Auditoria registra `input_field`, `input_type` e contador `patch_bytes`, sem nenhum corpo dos argumentos ou diff completo. Na 0.2.8, o contador já se chamava `patch_bytes`: esse nome no log antigo não comprova o argumento original do modelo.
- Sem alegação de API real; reteste NVIDIA reservado ao coordenador. Detalhes em [PATCHES-0.2.9.md](PATCHES-0.2.9.md).

## 0.2.8 — continuidade segura de patches por arquivo

- Plano de patch em memória; `preview_patch` retorna `plan_id` estável e estados por caminho. Mantidas as 15 ferramentas e os schemas existentes.
- `apply_patch` mantém `{preview_id,path}` e exige uma confirmação manual por arquivo, inclusive em `--auto`. Após cada commit verdadeiro retorna estado do plano e token de continuação para os alvos pendentes íntegros; a chamada seguinte usa `next_preview_id` como `preview_id`.
- Revalida todos os alvos antes/depois de cada confirmação, incluindo snapshots pós-commit. Mudanças externas, undo/redo ou conflito invalidam continuação. Até quatro tokens em memória, não restaurados em sessões; negação/stop/conflito não emitem token.
- Fallback conservador: sem atomicidade global ou rollback multifarquivo. Sem journal durável, locks e fsync de diretórios, recuperação após crash não é confiável; rollback pode sobrescrever mudanças externas e falhar. Avisos de continuação/histórico após commit não desfazem o commit. Undo/redo segue individual.
- Nenhuma chamada à API NVIDIA real, leitura de credenciais ou acesso ao Zino-HD nesta documentação; teste real do modelo permanece reservado ao coordenador. Não se declara contagem nem resultado final de testes.

## 0.2.7 — patches: prévia combinada, aplicação atômica individual

- Preserva os 13 schemas existentes e acrescenta preview_patch/apply_patch (catálogo 15/9).
- Parser Add/Update estrito, contexto único e hunks ordenados; rejeita deletes/moves/renames, links, binários, travessia, duplicatas e entrada malformada. Prévia integral, sem aprovação truncada.
- Alternativa conservadora explícita: nenhuma transação multifarquivo. Uma aprovação manual aplica somente um alvo e consome a prévia, inclusive em --auto; deny prevalece. Todos os alvos são revalidados.
- Escritor Linux com diretórios ancorados, staging e fsync, backup privado, publicação atômica individual e limpeza em falhas pré-commit. Undo/redo mantém histórico individual e checagem de conflitos.
- Testes locais Node 22.22.1 de parser, políticas, conflitos, preparação/falhas, histórico e terminal. Contagens efetivas em VALIDACAO-0.2.7.md. Sem API NVIDIA, sem credenciais, sem acesso/instalação/teste no Zino-HD.
- README/especificação e contrato de patches atualizados. Não alega paridade completa com OpenCode; não promete isolamento contra filesystem hostil ou durabilidade transacional em queda de energia.

## 0.2.6 — correção de streaming NIM-compatible

- Trata campos opcionais null de delta, id/type/function e name/arguments como ausentes; permite role assistant redundante antes do finish, sem aceitar troca de role.
- Rejeita SSE event:error mesmo quando o data parece choices vazio ou DONE, sem expor o corpo. Rejeita function em formato array.
- Preserva finish coerente + DONE delimitado, limite 2 MiB/16 ferramentas/120 s, validação de toda a rodada, cancelamento/PARAR, sem retries ou downgrade automático.
- Acrescenta fixtures NIM-like sintéticas, divisão em todos os limites de bytes, UTF-8/CRLF/CR, truncamento exaustivo e integração sem execução parcial. Preserva as 13 ferramentas e políticas.
- Nenhuma API real ou credencial acessada nesta revisão; causa exata do erro real anterior não confirmada sem o stream bruto. Reteste real do modelo depende de nova autorização. Zino-HD intocado.

## 0.2.5 — streaming opt-in (incremental)

- Adiciona `--stream` (padrão desativado) e `--no-stream` para JSON legado; quando ambas aparecem, a última flag vence. Preserva as 13 ferramentas, aprovações, permissões e TUI preta/dourada.
- Streaming SSE OpenAI Chat Completions em `/chat/completions`: trata fragmentos UTF-8, CRLF e `data:` multilinha; limites de 2 MiB, 120 s totais e 16 chamadas de ferramenta. Só conclui com `finish_reason` `stop`/`tool_calls` e `[DONE]`.
- Argumentos de chamadas de ferramenta são reunidos e validados em toda a rodada antes de qualquer execução. Resposta incompleta/erro/`length`/`content_filter` não executa ferramentas; prévia parcial não é confirmação e não é persistida em erro.
- Sem retry/fallback automático de rede. `application/json` em resposta a `stream: true` é aceito passivamente na mesma resposta, sem progresso. Provedores sem SSE neste contrato devem usar `--no-stream`; nomes de provedores não certificados, nenhuma API real testada.
- Ctrl+C envia sinais de cancelamento; `.orus/PARAR` é consultado a cada 200 ms e aborta request em andamento. Redação incremental conservadora pode atrasar tokens/suspeitas até conclusão; segredos desconhecidos são melhor esforço, não canal de credenciais.
- Node 22.22.1, biblioteca padrão, sem dependências ou runtime bundled. Sem Responses API, Anthropic/Gemini nativos, reasoning events, streaming multimodal/áudio; token usage somente se fornecido pelo provedor, sem auto-downgrade. Sem teste de hardware Zino ou API real. Plano de testes atualizado; nenhum resultado final é inferido.

## 0.2.4 — question (incremental)

- Preserves all 12 existing tool schemas and adds `question` as the 13th tool at the end; read-only/plan exposes eight tools (seven inspections plus question). Release variant: `question-tui-13tools`.
- `question` accepts `header`, `question`, and optional `choices` (up to 12 `{label, description?}` options); answer by number, label, or free text; `/cancel` and `/cancelar` cancel. One question at a time, no multi-select. Non-TTY returns explicit `inputRequired` without waiting; input remains disabled during `--ciclo`, even with a TTY.
- Question text and answers are omitted from logs (metadata only). Answers are returned to the API; opted-in sessions may retain sanitized content. Redaction is not infallible; do not use as a credentials channel. The tool does not authorize actions or grant permissions: `ask` still requires separate manual confirmation and `deny` prevails.
- Incremental interaction inspired by [OpenCode Question](https://opencode.ai/docs/tools/#question); not an OpenCode installation or full parity claim. Historical entries below remain unchanged.

## 0.2.3 — permissões opt-in e contexto de projeto

- `--permissions ARQUIVO` opt-in: JSON estrito version 1, `tools` com `*`/nomes do catálogo e valores `ask`/`deny` (sem `allow`), caminho relativo ao projeto. Regra específica prevalece; ausência mantém default. Snapshot startup, sem reload. `--permissions-check` offline sem API/.orus; `--tools` oculta denies; `/permissions` local mostra regras. `ask` força confirmação manual via controlApprove mesmo em `--auto`, inclusive inspeção; sem TTY nega. Undo/redo bloqueado conservadoramente se escrita dedicada deny.
- `src/project-context.mjs` carrega somente ORUS.md/AGENTS.md da raiz, nessa ordem, antes de pedido/ciclo/resume. Apenas ENOENT ignorado; symlink/hardlink, binário ou UTF-8 inválido falham. Limites 32 KiB por arquivo/48 KiB total em bytes; erro/deny/ask recusado interrompe antes da API. `--no-project-context` desliga auto-load; `/context` mostra metadados sem corpo. Conteúdo sanitizado é mensagem user efêmera, não system; sem gravação automática no histórico, embora o modelo possa repeti-lo e leituras explícitas persistam.
- Política não é sandbox; ferramentas alternativas podem ler/contornar; host observer/relatórios/estado/sessões fora da política. `--init` permanece manual.
- OpenCode possui allow/ask/deny, padrões por comandos/caminhos e agente; AGENTS com hierarquia/globs/global. Sem alegação de paridade: faltam streaming, LSP/diagnóstico, patch multi-arquivo/diff rico, compactação, integrações/subagentes/MCP. Sem acesso Zino-HD ou testes hardware; apenas JS stdlib Node 22. Ver `TESTES.txt` para a suíte Node e `TESTES-TERMINAL.txt` para quatro cenários CLI/TUI com PTY real e API simulada.

## 0.2.2 — workflow, sessões opt-in e inicialização local (histórico)

- Acrescenta `--mode plan|build`: padrão build; plan restringe a sete ferramentas read-only/prévia e bloqueia as cinco de escrita/processo inclusive chamada direta e `--auto`. `/mode build` requer comando explícito do operador. `--read-only` segue permanente, sem possibilidade de liberação. Cabeçalho TUI acompanha modo.
- Histórico em memória por padrão. Persistência explícita por `--sessions`/`--new-session` ou `--resume UUID`; nova sessão nunca escolhe latest implicitamente. `--list-sessions` offline/read-only. Comandos `/session` apenas com opt-in; `/new` limpa memória ou cria sessão.
- Sessões em `.orus/sessions`, JSON com diretório 700/arquivos 600, até 1 MiB, vinculadas ao root. Sem criptografia, locks, rotação ou autosumarização; contexto 180k falha pedindo `/new`. Só tarefas concluídas salvam; falha/parada pode perder mensagens recentes, sem desfazer efeitos. Modo e permissões não são salvos/restaurados. Conteúdo pode permanecer local e ser reenviado à API; sanitize não é infalível; logs/backups permanecem.
- `--init` offline, sem API/shell/install; analisa listagem e `project_info`, até 20 nomes raiz e scripts; prévia ORUS.md completa e confirmação manual mesmo em auto. Não sobrescreve existente; negação não cria arquivos. `/init` usa mesmo fluxo manual. ORUS.md pode orientar via `read_file`, mas não há auto-load nem execução cega.
- `/undo`/`/redo` sempre confirmação manual; somente edições write_file/replace_text e init na execução corrente, estado em memória global do processo separado de sessões, até 100 entradas/4 MiB. Conflitos/links negam; undo de criação remove só arquivo. Não reverte shell/processos/deps/Git/transações/projetos/metadata; backups tradicionais continuam.
- Comandos locais não acrescentam ferramentas: catálogo fixo em 12. `--ciclo` incompatível com sessions/plan/init para manter contexto novo e salvaguardas do host observer.
- Contagens finais e saída completa em `TESTES.txt`. PREVIA-TUI.png é uma prévia histórica 0.2.1; TESTES-TERMINAL-0.2.2.txt registra smoke PTY real da 0.2.2 com API simulada. Node 22.22.1, mocks somente. API real, Zino hardware, systemd/journal reais, Windows/macOS, performance, multi-processo e corridas hostis não testados. É um marco incremental rumo a um workflow semelhante ao OpenCode, não paridade completa nem instalação desse produto.

## 0.2.1 — interface preta e dourada (opt-in)

- Nova TUI ANSI via `--tui`, com projeto, modelo, modo, 12/7 ferramentas, histórico rolável e status. Prévia `--tui-demo` sem API, credenciais ou ações; CLI simples preservada.
- Interface feita somente com biblioteca padrão Node, sem dependências nativas, spinner permanente ou modelo local. Redimensionamento, limpeza de controles, fechamento de tela/cursor e confirmações `sim` explícitas.
- Os módulos de ferramentas, execução, API, auditoria, daemon e observação permanecem iguais à 0.2.0 cumulativa. Sem TTY/ANSI ou com NO_COLOR, usa CLI simples; saídas offline permanecem texto/JSON.
- Testes automatizados ampliados e testes reais de PTY no sandbox com API local simulada: cores, entrada/resize, PageUp/PageDown, Ctrl+C/Ctrl+D e aprovação/negação. Contagens finais em `TESTES.txt`; nenhum acesso ao Zino-HD.

## 0.2.0 — variante cumulativa 12tools

- Refatorada diretamente sobre a 0.1.2, preservando as 12 ferramentas, seus esquemas e proteções, em vez da base de cinco ferramentas da entrega 0.2.0 anterior.
- Catálogo normal: `list_files`, `read_file`, `write_file`, `replace_text`, `run_command`, `find_files`, `search_text`, `read_lines`, `preview_edit`, `project_info`, `check_syntax`, `run_tests`. `--read-only` mantém sete; `--tools`/`--about` offline preservados.
- Programação continua como identidade e escopo padrão, com plano, busca, prévia, pequenas edições e testes. Homelab só por opt-in explícito em `--auto` ou `--ciclo`, no objetivo autorizado.
- Sem `--auto`, toda escrita e processo exige `sim`; sem TTY, negar. `--auto` exige `--project` e cobre `write_file`, `replace_text`, `run_command`, `check_syntax` e `run_tests`.
- Controles 0.2.0 mantidos: auditoria JSONL, limpeza de segredos conhecidos, validação de backups, PARAR com saída 0, ciclos sequenciais, tarefa relida, estado persistido, relatórios UTC, limite mínimo de ciclo e espaçamento de chamadas API.
- Auditoria e decisão de aprovação isoladas por invocação em todas as ferramentas. Parada antes/depois de aprovação e antes de processos; `EmergencyStop`/`SafetyError` não são convertidos em erro recuperável pelas ferramentas de diagnóstico e testes.
- Resultados de leitura no log resumem metadados, sem linhas, snippets, diff ou corpo de scripts. Saída de comandos e argumentos de edição continuam limitados; a redação de segredos não é infalível.
- Observador read-only mantém systemctl/journalctl fixos para serviços de `servicos.txt`, sem disponibilizar processos ao modelo. Unidade systemd, ambiente sem chave e tarefas de exemplo preservados, não instalados.
- Testes de integração agora usam `process.execPath` e caminhos relativos ao próprio pacote, sem executar por engano a árvore de uma versão anterior. Suíte ampliada para os controles das 12 ferramentas, privacidade e concorrência de aprovações.
- Entrega atual: suíte completa com Node 22.22.1 na origem e após extração do ZIP. Resultados completos em `TESTES.txt`; proveniência e catálogo em `BUILD-INFO.json`; hashes em `SHA256SUMS`. API real, systemd real, permissões de journal e hardware permanecem sem teste. Zino-HD não acessado, instalado ou alterado.

## 0.1.2 — histórico da base

- Versão cumulativa: mantém as 9 ferramentas da 0.1.1 e acrescenta `project_info`, `check_syntax` e `run_tests` (12 ferramentas no total).
- `project_info` lê `package.json` e lista scripts sem executá-los.
- `check_syntax` usa `node --check` para `.js`, `.mjs`, `.cjs`, não executa o código, mas exige aprovação e não é read-only.
- `run_tests` executa somente caminhos explicitamente informados (1–20 arquivos `.test.js/.mjs/.cjs`) com `node --test`; requer aprovação e não descobre testes nem instala dependências.
- `--read-only` oferece sete ferramentas de leitura; `--tools` reflete esse modo.

## 0.1.1 — histórico da base

- Delimita o Orus como especializado em programação, não assistente geral, administrador de servidores ou automação pessoal. Especialização não é garantia de resultados; a exceção opt-in de homelab foi introduzida na 0.2.0.
- Ferramentas: `list_files`, `read_file`, `write_file`, `replace_text`, `run_command`, `find_files` (substring literal), `search_text` (consulta literal), `read_lines` (até 200 linhas) e `preview_edit` (ocorrência única, diff simples `-`/`+` não aplicável, sem escrita).
- Aprovação explícita obrigatória para escrita e processos; sem TTY, negar. `--read-only` libera seis ferramentas de leitura.

## Base comum preservada

- API remota OpenAI Chat Completions com ferramentas; `ORUS_API_KEY` e `ORUS_MODEL` obrigatórias, aliases `OPENAI_*`; `ORUS_BASE_URL` padrão `https://api.openai.com/v1`. Não lê `.env` e não inclui credenciais/modelo local.
- Node >=22, alvo Linux, zero dependências npm/binários nativos; `npm test` sem `npm install`.
- `--tools`, `--about` e `--doctor` offline (doctor retorna 1 sem configuração completa); `--max-steps` padrão 12, máximo 50.
- Limites e salvaguardas em `ESPECIFICACAO.md`. Playground incluído na pasta raiz `orus/`.

### Validação histórica da base 0.1.x

A entrega 0.1.x registrava testes em Linux x64/Node 24.19.0 com API simulada, sem provedor ou hardware real. Este registro é histórico, não descreve o runtime da entrega atual, testada com Node 22.22.1. Não inferir compatibilidade de CPU ou desempenho no Zino-HD a partir dos testes no sandbox.
