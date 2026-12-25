# Orus 👁️

Agente de programação para terminal escrito em Node.js puro, sem nenhuma dependência npm. Lê e altera projetos com aprovação manual, prévia de diff e verificação antes de declarar qualquer tarefa pronta — e mapeia o projeto offline, sem gastar token. Criado para hardware antigo, atualmente em uso em homelab num Zino HD.

![TUI do Orus 0.2.21 em prévia offline, com o olho de Orus no canto superior direito](docs/images/orus-tui.svg)

*Prévia offline da TUI (`--tui-demo`), gerada a partir da saída ANSI real da versão 0.2.21. Nenhuma API ou ferramenta foi executada para produzir a imagem.*

## O que ele faz

- Conversa no terminal (CLI simples ou TUI preta e dourada) e trabalha num projeto com 15 ferramentas: ler, buscar, editar, aplicar patches com prévia, rodar comandos e testes.
- **Aprovação manual por padrão:** sem `--auto`, toda escrita ou processo exige digitar `sim`. Patches são aplicados um arquivo por vez, sempre com confirmação, mesmo em `--auto`.
- **Verificar antes de declarar pronto:** `node --check` automático após escrita JavaScript, alertas sobre import sem dependência declarada, pacote nativo arriscado para hardware fraco e segredo literal (indicado só por arquivo/linha, sem exibir o valor).
- **Registro local de evidências:** o resumo de cada pedido separa o que foi realmente gravado e testado do que o modelo apenas relatou.
- **Economia de contexto e de cota:** compactação de histórico, tetos por resultado, orçamento de tokens por pedido e failover entre provedores compatíveis com a API Chat Completions (inclusive em 401/403 e 429).
- **Ferramentas offline, sem gastar token:** `/mapa` gera um mapa do projeto, `/especificar` quebra uma tarefa em etapas com critérios de aceite, e `--doctor`, `--tools` e `--help` funcionam sem chave de API.
- Modos `plan` (somente leitura e prévia) e `build`, sessões opt-in, skills e comandos em Markdown, e observação de homelab somente por opt-in explícito.

## Requisitos

- **Linux** (o fluxo de patches atômicos, o deploy systemd e o observador de homelab são específicos de Linux) e **Node.js 22 ou mais recente**. Não é necessário `npm install`: não há dependências.
- Hardware modesto basta para o agente em si — ele foi criado para um Zino HD antigo com 5 GB de RAM — porque o modelo roda remotamente, num provedor compatível com Chat Completions. A chave fica em variável de ambiente, nunca em arquivo do projeto.
- **Windows 7 não é suportado:** o Orus exige Node.js 22+, e o Node.js 22 exige Windows 8.1 ou superior. Em Windows 10/11 o projeto ainda não foi validado; partes como patches atômicos, permissões de sessão e o observador systemd são Linux-only.

## Início rápido

```sh
git clone https://github.com/DevDouglas97/OrusAgent.git
cd OrusAgent

# Ver a TUI sem chave, sem API e sem alterar arquivos:
node bin/orus.mjs --tui-demo

# Mapear um projeto offline, sem gastar token:
node bin/orus.mjs --project /caminho/do/projeto --mapa

# Conversar com um provedor (a chave vai na variável de ambiente):
export ORUS_API_KEY="sua-chave"
export ORUS_MODEL="nome-do-modelo"
node bin/orus.mjs --tui --project /caminho/do/projeto
```

Sem `--tui`, a CLI simples funciona do mesmo jeito. Use `--mode plan` ou `--read-only` para inspecionar sem permitir escrita nem processos. A lista completa de opções está em `node bin/orus.mjs --help`.

## Estado atual

Versão **0.2.21**, com suíte de **529 testes** passando como usuário comum. O Orus está instalado e em uso no homelab do autor, num Zino HD com Node.js 22.22.1. Limites conhecidos: sem pesquisa web, sem verificação dedicada para linguagens além de JavaScript, Python, CSS e HTML, sem transação multifarquivo e sem paridade completa com agentes maiores como o OpenCode. Detalhes e limites completos estão nas seções abaixo e no [CHANGELOG](CHANGELOG.md).

---

## Versão 0.2.21 — mapa do projeto sem gastar token

- **0.2.21 — mapa offline:** `/mapa [--salvar]` no interativo e `--mapa`/`--mapa-salvar` na CLI geram relatório Markdown do projeto (estrutura, pontos de entrada, maiores arquivos, dependências × imports, código sem teste provável, TODO/FIXME, segredo literal só arquivo/linha) sem nenhuma chamada de API. Funciona sem chave e em `--read-only` (sem salvar); salvar exige aprovação manual ou flag explícita.

As seções a seguir descrevem o comportamento atual (0.2.21) em detalhe. Seções marcadas como histórico registram o estado da época e não valem como descrição atual; em caso de divergência, vale o topo deste arquivo e o [CHANGELOG](CHANGELOG.md).

**Novidades das 0.2.17–0.2.20** (detalhes no [CHANGELOG](CHANGELOG.md)):

- **0.2.17 — verificar antes de declarar pronto:** alertas do host na prévia (import sem dependência no `package.json`, pacote nativo arriscado no Zino-HD, segredo literal sem exibir o valor), `node --check` automático após escrita JS, pedido incompleto se a sintaxe falhar, rota de recuperação do patch por tipo de recusa e `/continuar` com histórico compactado + evidência.
- **0.2.18 — contexto, cota e provedores:** compactação determinística do histórico, deduplicação de leituras, tetos por resultado/rodada, `--token-budget` (padrão 150000), reserva de rodadas para verificação, freio de erros repetidos, failover também em 401/403 com pausa longa, `Retry-After` respeitado, cooldown persistente e cota contando tentativas.
- **0.2.19 — pegada no Zino-HD:** deploy oneshot+timer (`--uma-vez`), teto de heap nas units, subprocessos serializados com ambiente por allowlist e abort pelo PARAR, poda de backups, auditoria por metadados com rotação, TUI com throttle, busca/leitura econômicas e CSS/HTML em somente leitura.
- **0.2.20 — consolidação:** `/especificar [--salvar] <pedido>` gera especificação por etapas com critérios de aceite, 100% local e sem gastar token; prévia de diff colorida no TUI. Pesquisa web continua fora de escopo.

**Novidades da 0.2.16** (detalhes no [CHANGELOG](CHANGELOG.md)):

- **Failover entre provedores (`--providers examples/providers.exemplo.json`).** Se um provedor devolver 429, 500, 502, 503, 504, estourar o tempo ou perder a conexão, o Orus refaz a chamada no próximo da lista, com o mesmo histórico, antes de qualquer ferramenta rodar. A chave fica em variáveis de ambiente (o JSON só guarda o nome da variável). Mostre o estado com `/provedores`.
- **Skills e comandos em Markdown:** `~/.orus/skills/<nome>/SKILL.md`, `skills/<nome>/SKILL.md` no projeto (com confirmação) e comandos `/nome` em `comandos/*.md`. Exemplos em `examples/skills/` e `examples/comandos/`.
- **`/continuar`** retoma um pedido interrompido; **resumo por pedido** no fim de cada tarefa; **`--quota N`** avisa antes do 429; **`--retry-500`** inclui o HTTP 500 no retry.
- **`check_syntax` também para CSS e HTML** (verificação estrutural).

```bash
export NVIDIA_API_KEY=...   # nunca cole chaves em arquivos do projeto ou no chat
export OPENROUTER_API_KEY=...
orus --providers ~/.orus/providers.json --quota 40 --api-attempts 2 --tui --project ~/meu-projeto
```

---

# Histórico: Orus 0.2.15 — suporte a Python e o olho de Orus no TUI

**Novidades da 0.2.15** (detalhes no [CHANGELOG](CHANGELOG.md)):

- **Python em `check_syntax` e `run_tests`.** `check_syntax` aceita `.py` e compila com `python3 -I -B` sem executar nem gravar bytecode. `run_tests` aceita `test_*.py` e `*_test.py` e roda `python3 -B -m unittest -v`, usando a biblioteca padrão, sem instalar nada. Cada chamada usa uma só linguagem; pastas e arquivos precisam ter nomes de identificador Python (letras, números e `_`). Exige `python3` no PATH; sem ele o resultado é `python_indisponivel`, nunca "aprovado". As ferramentas continuam sendo as mesmas 15, com a mesma aprovação manual (ou `--auto` explícito).
- **O olho de Orus no TUI.** Em terminais de 64 colunas por 14 linhas ou mais, um olho em pixel art aparece no canto superior direito do cabeçalho. Ele muda conforme o estado: ocioso (pisca de vez em quando), pensando (a íris varre de lado a lado), ferramenta (íris amarela), aguardando aprovação (laranja) e erro (vermelho). O estado é inferido do texto do status. Em terminais menores, aparece só `(o)` na linha de status. `ORUS_NO_EYE=1` remove o olho e `ORUS_NO_ANIMATION=1` o deixa parado. Veja a prévia com `node bin/orus.mjs --tui-demo`.
- Variáveis `PYTHON*` herdadas do ambiente não chegam aos processos filhos, assim como já acontecia com `NODE_PATH`.

Limite que continua valendo: não há verificação dedicada para outras linguagens (TypeScript, Go, Rust, etc.); nesses casos o agente só pode usar `run_command`, com a aprovação habitual.

---

# Histórico: Orus 0.2.12 — retry limitado, backoff e cancelamento

Agente de programação com CLI e TUI opcional. Esta revisão contém repetição de patches recusados no host, orienta recuperação com leitura literal e acrescenta registro factual de escritas e testes. São mantidas as 15 ferramentas, a prévia completa e a aprovação manual por arquivo, inclusive em `--auto`. Não há transação multifarquivo nem paridade completa com OpenCode. Programação é o escopo padrão; homelab somente por opt-in explícito.

**Registro histórico da 0.2.12:** na época, a chamada "Fase 1" daquele plano antigo estava em implementação e a "fase 2" dele não tinha começado — isso não se refere às fases das versões 0.2.17–0.2.19, já entregues (ver topo deste README). Leia [as mudanças e limites da 0.2.12](FASE1-0.2.12.md) e [o contrato anterior](FASE1-0.2.11.md). Continua valendo que a aprovação local da suíte não substitui tarefas reais em projetos descartáveis com o modelo selecionado. Na época da 0.2.12 a validação era só local, sem acesso ao Zino HD real.

Desde a 0.2.17, a recuperação depende do tipo de recusa: erro de **formato** (linha sem prefixo, envelope inválido) libera `replace_text`/`write_file` e, na segunda ocorrência, bloqueia `preview_patch` no pedido; erro de **conflito** (contexto não bate, alvo mudou) mantém a rota de reler e gerar nova prévia, com escrita direta e shell bloqueados. Um patch idêntico recusado não é executado de novo, mesmo trocando o alias; três recusas consecutivas ou cinco no pedido interrompem a tarefa. Nenhum bloqueio corrige o patch automaticamente nem garante que o modelo se recupere.

O `REGISTRO LOCAL` acompanha respostas e erros com escritas confirmadas, pendências observadas e testes por alvo, incluindo falhas, truncamento e desatualização após escrita ou shell. Recuperação pendente substitui a narrativa final por aviso de pedido incompleto, e o CLI retorna erro em execução avulsa. Em streaming, texto anterior à validação continua sendo prévia, não certificado. `reported` significa apenas relato produzido, nunca conclusão validada da tarefa.

## Novidade: patches seguros em duas etapas

Leia [o contrato de patches 0.2.10](PATCHES-0.2.10.md) e o histórico [0.2.8](PATCHES-0.2.8.md). `preview_patch` exige exatamente um campo textual: `{patch: string}` (canonical) ou `{patch_bytes: string}` (alias textual); ambos, nenhum, não string ou campos desconhecidos são rejeitados. O alias não é compatibilidade com formato binário/numérico anterior. O corpo Add/Update permanece estrito; somente o LF após End Patch é opcional. A ferramenta valida até 16 alvos e retorna plano em memória com `plan_id` e `file_statuses`. `apply_patch` recebe `preview_id` e `path`, exige confirmação manual por arquivo inclusive em `--auto` e consome o token. Após commit confirmado, retorna status do plano e `next_preview_id` se restarem alvos íntegros; use esse valor na chamada seguinte como `preview_id`. Todos os alvos são revalidados antes/depois de cada confirmação; mudanças externas, undo/redo ou conflito invalidam continuação. Atualizações usam commit atômico individual, staging, backup e histórico. O fluxo de gravação de patches é Linux-only e requer diretórios de destino existentes. Não suporta delete/move/rename, links, binários, CRLF ou hunks ambíguos.

Não há atomicidade global nem rollback multifarquivo confiável: commit por arquivo sem journal durável, locks e fsync de diretórios não assegura recuperação após crash; rollback poderia sobrescrever alterações externas e também falhar. Ainda faltam recursos de IDE/LSP, integrações e aplicação transacional de um projeto inteiro. A compactação de contexto, que faltava nesta lista, entrou na 0.2.18.

JavaScript puro e biblioteca padrão do Node.js 22+, sem dependências npm, compilação, módulos nativos ou modelo local. O pacote não inclui runtime nem credenciais. Suíte da 0.2.21: 529 testes, todos passando como usuário comum em ambiente de desenvolvimento. A versão está instalada e em uso no Zino HD do autor (Node.js 22.22.1); medições formais de desempenho no hardware ainda não foram registradas.

## Interface preta e dourada

Ative com `--tui`. O fundo é preto, os títulos e controles são dourados e o conteúdo usa texto claro. O painel mostra projeto, modelo, modo de execução (atualizado ao alternar plan/build), quantidade de ferramentas, histórico e estado atual. Sem essa opção, a CLI simples continua funcionando como antes.

As imagens abaixo foram renderizadas a partir da saída ANSI real da TUI na versão 0.2.21 (`--tui-demo`), com o olho de Orus nos estados ocioso, pensando, ferramenta, aguardando aprovação e erro. É uma demonstração visual sem API ou ferramentas executadas, não uma sessão com provedor real.

![Estados do olho de Orus na TUI: ocioso, pensando, ferramenta, aguardando aprovação e erro](docs/images/orus-tui-estados.svg)

```sh
# Ver somente a aparência, sem chave, API ou alterações de arquivos:
node bin/orus.mjs --tui-demo
# Conversa real, usando as variáveis de API já configuradas:
node bin/orus.mjs --tui --project /caminho/do/projeto
# Plano: nove ferramentas (oito inspeções/prévias e question); bloqueia escrita e processos:
node bin/orus.mjs --tui --mode plan --project /caminho/do/projeto
```

Use um terminal ANSI de 256 cores, preferencialmente 80 colunas por 24 linhas ou maior; funciona por SSH, não é interface web. PageUp/PageDown revisam o histórico, Enter envia, `/sair` encerra a conversa e Ctrl+C encerra a sessão com restauração da tela/cursor. Ctrl+D fecha uma pergunta pendente. Janelas pequenas usam apresentação compacta; caminhos/textos podem ser recortados na área fixa. O histórico visual é limitado a 96 mil caracteres/16 mil linhas, não é um arquivo de conversa e não substitui os logs operacionais.

Sem entrada **e** saída TTY, com `TERM=dumb` ou `NO_COLOR` não vazio, `--tui` recua para a CLI simples e avisa. `--tui-demo` apenas explica a limitação nesses casos; nunca inicia o agente. `--tools`, `--about`, `--help` e `--doctor` continuam em texto/JSON puro mesmo acompanhados de `--tui`, sem criar estado ou chamar API.

**A TUI não autoriza ações.** Sem `--auto`, continua necessário digitar `sim` em cada escrita/processo; Enter vazio ou outra resposta nega. Não há tecla de aprovação rápida ou botão que ative o modo automático. Os detalhes da ação aparecem no histórico, revisáveis com PageUp/PageDown. Textos recebidos passam pela limpeza de segredos conhecidos e controles de terminal são removidos antes de desenhar; isso não torna código ou modelo confiável. A tela é atualizada por eventos, com throttle de redraw durante o streaming (0.2.19) e prévia de diff colorida (0.2.20; `NO_COLOR` mantém a CLI simples). Para systemd, mantenha a CLI sem `--tui`; em um terminal interativo, ela também pode acompanhar `--ciclo`, sem mudar seus limites ou a parada PARAR.

## Ferramentas e aprovações

15 ferramentas: `list_files`, `read_file`, `write_file`, `replace_text`, `run_command`, `find_files`, `search_text`, `read_lines`, `preview_edit`, `project_info`, `check_syntax`, `run_tests`, `question`, `preview_patch` e `apply_patch`. `question` esclarece requisitos, nunca autoriza ações. `project_info` não executa scripts. `preview_edit` permanece a prévia pontual anterior; o novo patch tem contrato próprio.

Sem `--auto`, escrita/processo exige `sim`; sem TTY é negado. `ask` exige confirmação mesmo com `--auto`; `deny` bloqueia. As cinco ferramentas anteriores de escrita/processo mantêm o comportamento: `write_file`, `replace_text`, `run_command`, `check_syntax` e `run_tests`. A sexta, `apply_patch`, exige aprovação manual sempre e também respeita negações das duas ferramentas de escrita. `check_syntax` de JS/Python é processo; o de CSS/HTML é análise em memória e, desde a 0.2.19, pode executar mesmo em somente leitura (o catálogo continua mostrando 9 ferramentas). `run_tests` executa código arbitrário, sem isolamento. Desde a 0.2.17 o host também roda `node --check` automaticamente após escrita JS confirmada, sem depender de o modelo chamar a ferramenta.

Plan/read-only disponibiliza nove ferramentas: as oito anteriores de inspeção/question mais `preview_patch`. As seis mutáveis ficam bloqueadas, também em chamada direta ou `--auto`. `/mode build` continua ação explícita do operador e não supera `--read-only`. `--tools` mostra catálogo JSON offline máximo 15/9, antes dos denies. `--permissions-check`, `--about`, `--help`, `--version` e `--doctor` mantêm comportamento offline.

## Uso

```sh
node bin/orus.mjs --about
node bin/orus.mjs --tools
node bin/orus.mjs --tools --read-only
npm test
node bin/orus.mjs --project /caminho/do/projeto "Explique este projeto"
node bin/orus.mjs --project /caminho/do/projeto --read-only "Revise o código"
```

Não é necessário `npm install`. Node 22+ precisa já funcionar; não se avalia CPU nem se resolve ISA requerida pelo Node. A API é remota, compatível com OpenAI Chat Completions e chamadas de ferramentas. Sem `--providers`, `ORUS_API_KEY` e `ORUS_MODEL` são obrigatórias e `ORUS_BASE_URL` é opcional (padrão `https://api.openai.com/v1`); aliases `OPENAI_*` aceitos, com `ORUS_*` prioritário. Com `--providers`, cada provedor aponta para o nome da variável com a sua chave (ex.: `NVIDIA_API_KEY`). Não carrega `.env`. Comandos offline (`--mapa`, `/especificar`, `--doctor`, `--tools`, `--version`) não exigem chave. A chave é da sua conta no provedor: trocar de versão do Orus não exige gerar chave nova.

Opções principais: `--project`, `--model`, `--base-url`, `--max-steps` (padrão 12, máximo 50), `--version`, `--help`, `--doctor`, `--read-only`, `--tools`, `--about`, `--tui`, `--stream`/`--no-stream`, `--mode plan|build`, `--sessions`, `--resume UUID`, `--init`, `--permissions ARQUIVO`, `--providers ARQUIVO`, `--quota N`, `--token-budget N` (padrão 150000), `--mapa`/`--mapa-salvar`, `--uma-vez`; nenhuma variável de ambiente ativa a interface ou a autoaprovação. A lista completa e atual está em `--help`.

## Streaming de resposta (opt-in)

```bash
node bin/orus.mjs --stream --project /caminho/do/projeto "Explique este projeto"
node bin/orus.mjs --tui --stream --project /caminho/do/projeto
# Sem SSE: remova --stream ou use --no-stream. Aprovação manual segue padrão.
```


`--stream` habilita streaming SSE compatível com OpenAI Chat Completions em `/chat/completions`; o padrão continua não-streaming (`false`). `--no-stream` seleciona explicitamente JSON legado. Se ambas as flags forem fornecidas, vence a última na linha de comando. O formato continua compatível com a interface CLI/TUI e não altera as ferramentas, permissões ou aprovações.

O leitor SSE aceita fragmentos UTF-8, delimitadores CRLF e campos `data:` multilinha. Limites: corpo agregado de 2 MiB, 120 s totais e até 16 chamadas de ferramenta por resposta. Uma resposta streaming só é completa se terminar com `finish_reason` `stop` ou `tool_calls` e o marcador `[DONE]`. Argumentos de ferramentas são acumulados e validados em conjunto durante cada rodada; nenhuma ferramenta é executada até todas as chamadas da rodada estarem completas e validadas. Resposta incompleta, erro, `length` ou `content_filter` não executa ferramentas. Prévia parcial não é confirmação e, em erro, não é persistida.

Por padrão não há retry de API. O opt-in `--api-attempts 2` ou `--api-attempts 3` permite somente repetir respostas HTTP 429, 502, 503 e 504 antes de qualquer leitura de resposta, com backoff de 1,6 s e 3,2 s. O limite é de tentativas totais, não retries adicionais. Não se repetem erros de transporte, timeout, JSON inválido ou streaming parcial, nem ferramentas locais. Reenvios ao provedor podem gerar cobrança duplicada: não há garantia de idempotência. O timeout de 120 s cobre o conjunto de tentativas e esperas; Ctrl+C e PARAR também interrompem o backoff. Com `--providers`, há failover entre provedores também em 401/403 (pausa longa de 1800 s; se todos responderem auth, o pedido para com erro de configuração), e o cabeçalho `Retry-After` é respeitado no cooldown do provedor (0.2.18). Sem `--providers`, não há troca de provedor. Se o servidor responder `Content-Type: application/json` mesmo a `stream: true`, essa mesma resposta JSON é aceita como fallback passivo, sem progresso parcial. Provedores sem SSE conforme este contrato devem usar `--no-stream`; a compatibilidade com a NVIDIA é a do uso real do operador; a suíte local não chama o provedor. Ctrl+C envia sinais de cancelamento; `.orus/PARAR` é consultado a cada 200 ms e aborta a requisição em andamento. Nenhuma tool é iniciada a partir de dados parciais.

Na 0.2.6, campos opcionais de delta/chamada enviados como `null` são tratados como ausentes; `role: "assistant"` redundante é aceito antes do encerramento. Eventos SSE `event: error` falham sem revelar seu corpo. Funções malformadas como arrays são rejeitadas. Metadados de reasoning não são exibidos nem executados; isso não implementa uma interface de reasoning. Nada disso elimina a exigência de role assistant, finish coerente, `[DONE]` delimitado e validação completa dos argumentos. Detalhes, fontes e limites em [Correção do streaming NIM](CORRECAO-STREAMING-NIM.md).

A saída é liberada por palavras com uma cauda de segurança (ao menos 96 caracteres ou o tamanho do maior segredo conhecido); respostas muito curtas podem aparecer só no fim. A redação incremental é conservadora: pode atrasar tokens suspeitos/trechos até a conclusão e segredos desconhecidos permanecem melhor esforço; não use como proteção de credenciais. Node.js 22+ e biblioteca padrão, sem dependências nem runtime bundled. Limitação conhecida: o sanitizador de streaming ainda reprocessa o texto retido acumulado; o ganho atual é o throttle de redraw do TUI.

## Permissões opt-in e contexto de projeto

`--permissions ARQUIVO` opta explicitamente por política JSON relativa ao projeto; nunca há auto-load. Formato estrito com `version: 1` e objeto `tools`, aceitando apenas `*` ou nomes das 15 ferramentas e os valores `ask` ou `deny`; `allow` não existe. Regra específica prevalece sobre `*`; sem regra, comportamento padrão preservado. Snapshot imutável no startup, não recarrega, nem de sessão. `--permissions-check` mostra o JSON efetivo offline, sem API nem `.orus`; `--tools` respeita denies; `/permissions` local mostra regras disponíveis. `deny` oculta e recusa execução direta. `ask` exige confirmação `sim` via controlApprove em toda ação, inclusive inspeção, mesmo com `--auto`; sem TTY nega. Undo/redo é bloqueado se `write_file` ou `replace_text` estiver deny. Plan/read-only/PARAR preservados.

Exemplo válido de `permissions.json` na raiz do seu projeto:

```json
{
  "version": 1,
  "tools": {
    "run_command": "deny",
    "write_file": "ask",
    "replace_text": "ask",
    "check_syntax": "ask",
    "run_tests": "ask"
  }
}
```

```sh
# Ver regras e catálogo antes de usar a API:
node bin/orus.mjs --project /seu/projeto --permissions permissions.json --permissions-check
# Trabalhar com shell bloqueado e confirmação obrigatória para mudanças/testes:
node bin/orus.mjs --project /seu/projeto --permissions permissions.json --tui
```

Uma cópia do exemplo acompanha `examples/permissions-restricted.json`. O caminho de `--permissions` é sempre relativo a `--project`, não à pasta do Orus. Nenhum arquivo de configuração é criado automaticamente.

Não é sandbox: `run_command`/`run_tests` executam código arbitrário e podem contornar limites das ferramentas dedicadas. Negar `read_file` não protege caminhos; outras ferramentas podem ler. Negar processos ou escritas dedicadas isoladamente não impede outras vias. Observação host, relatórios, estado e sessões não são ferramentas do modelo nem abrangidos pela política.

O contexto de projeto é carregado automaticamente por padrão; `--no-project-context` desativa. `src/project-context.mjs` carrega somente `ORUS.md` e `AGENTS.md` da raiz, nessa ordem, antes de cada pedido/ciclo/resume, combinados sem precedência de confiança. Ignora apenas ENOENT; symlink/hardlink, binário e UTF-8 inválido falham. Limites em bytes: 32 KiB por arquivo, 48 KiB total. Erro, deny ou ask recusado interrompe antes da API. `--no-project-context` desliga auto-load; leituras explícitas continuam possíveis. `/context` local lista metadados sem corpo. Contexto sanitizado é mensagem user efêmera, não system; não é salvo automaticamente no histórico, mas o modelo pode repeti-lo e leituras explícitas são persistidas. Sem glob, URLs, herança ou referências recursivas; texto jamais altera políticas.

## Workflow, sessões e inicialização (opt-in)

Modo padrão `build` preserva o comportamento anterior. `--mode plan` limita as ferramentas do modelo às nove de inspeção/prévia/question; as seis ferramentas de escrita/processo são recusadas também em chamada direta, não apenas ocultadas, e `--auto` não as libera. No chat, `/mode build` só altera o modo por solicitação explícita do operador. `--read-only` é permanente e prevalece sobre qualquer alternância. Cabeçalho da TUI acompanha o modo atual.

Histórico de conversa fica somente em memória por padrão; logs e backups operacionais continuam ativos. Persistência exige `--sessions` ou `--new-session` (esta sempre cria sessão nova, sem retomar implicitamente a última), ou `--resume UUID`. `--list-sessions` funciona offline e somente leitura: não cria arquivos. No chat, `/session list|new|resume UUID` existe apenas quando sessões foram optadas. `/new` limpa a conversa em memória ou inicia uma nova sessão persistente. Sessões ficam em `.orus/sessions`, arquivos JSON modo 600 e diretório modo 700, limitadas a 1 MiB cada e vinculadas à raiz do projeto. Não há criptografia nem locks entre processos. Desde a 0.2.18, o histórico é compactado deterministicamente pelo host ao passar de 60% do limite local de 180 mil caracteres (resultados antigos de ferramentas viram resumo curto), com tetos por resultado/rodada e orçamento de tokens por pedido; só se mesmo assim o limite for atingido o pedido falha e solicita `/new` ou tarefa menor. Só tarefas concluídas são persistidas; falha/interrupção pode perder mensagens recentes, sem reverter efeitos já ocorridos. Conteúdo do projeto pode ficar local e ser reenviado à API em pedidos seguintes; sanitização de segredos não é infalível. Logs/backups existentes continuam. Modo, aprovações e permissões nunca são persistidos nem restaurados.

`--init` continua manual, offline e sem API/shell/instalação: analisa listagem e `project_info`, limita a 20 nomes da raiz e scripts, mostra prévia completa de `ORUS.md` e exige `sim`, mesmo com `--auto`. Nunca sobrescreve existente; negar não cria arquivos. `/init` mantém o mesmo fluxo.

`/undo` e `/redo` sempre pedem confirmação manual, inclusive com `--auto`; limitam-se a `write_file`, `replace_text`, `apply_patch` e `/init` no chat nesta execução. Memória global do processo, separada das sessões; iniciar conversa não a limpa. Até 100 entradas/4 MiB de snapshots. Conflitos de conteúdo ou links negam a operação. Undo de arquivo criado remove somente o arquivo, preservando diretórios. Não desfaz shell, processos, dependências, Git, transações/projetos/metadados; backups tradicionais permanecem.

`--ciclo` é incompatível com sessões, plan e init, preservando contexto novo por ciclo e salvaguardas do observador host. Comandos locais não são ferramentas de modelo; catálogo máximo de 15 ferramentas normais e nove em read-only/plan.

### Ferramenta question

`question` recebe `header`, `question` e opcionalmente `choices` (até 12 itens `{label, description?}`). Aceita resposta por número, label ou texto livre; `/cancel` e `/cancelar` cancelam. Uma pergunta por vez, sem seleção múltipla. Sem TTY, retorna `inputRequired` explicitamente e não aguarda entrada. Em `--ciclo` a entrada fica desativada mesmo com TTY, para manter execução contínua segura. Respostas retornam à API; perguntas e respostas não entram em logs, apenas metadados. Sessões opt-in podem guardar conteúdo sanitizado; redação não é infalível, portanto não use como canal de credenciais. Questionamento não concede autorização nem permissões: ação com `ask` ainda exige confirmação manual separada, e `deny` prevalece. Ver [documentação Question do OpenCode](https://opencode.ai/docs/tools/#question); é paridade incremental de interação, não instalação do OpenCode nem paridade total.

A entrada da resposta fica sem eco e não é adicionada ao histórico de edição/visual do terminal; isso não oferece criptografia nem impede o provedor de ver o texto enviado. Enter vazio retorna erro, não escolhe uma opção padrão. Ctrl+D retorna `inputRequired`; Ctrl+C encerra com código 130; `.orus/PARAR` interrompe também enquanto a pergunta aguarda. Em uma escolha por número, o retorno inclui `answer` (texto digitado), `selected` (rótulo escolhido) e `answered: true`; texto livre omite `selected`. Cancelar retorna `cancelled: true, answered: false`.

### Exemplo do novo fluxo

```sh
node bin/orus.mjs --tui --project /caminho/do/projeto --mode plan --sessions
# No chat: peça uma análise; depois /mode build para permitir mudanças aprovadas.
# /init cria ORUS.md após prévia+sim; /undo e /redo pedem sim separadamente.
node bin/orus.mjs --project /caminho/do/projeto --list-sessions
node bin/orus.mjs --tui --project /caminho/do/projeto --resume UUID --mode plan
```

## Operação contínua (opt-in)

`--auto` aprova automaticamente as cinco ferramentas `write_file`, `replace_text`, `run_command`, `check_syntax`, `run_tests`, inclusive sem terminal, exceto quando política `ask` exige confirmação ou `deny` bloqueia. Exige `--project` explicitamente na CLI; diretório atual/ambiente não substituem. Exibe aviso e registra a origem da aprovação. **Não é sandbox**: shell opera com permissões do usuário do processo e pode acessar caminhos fora do projeto. Backups protegem somente edições dedicadas, nunca comandos shell. Use conta dedicada sem privilégios; não rode como root.

Exemplos (use `--auto` somente em pastas conhecidas e com conta sem privilégios):

```sh
# Aprovação automática pontual, somente quando explicitamente desejada:
node bin/orus.mjs --project /caminho/do/projeto --auto "Revise e teste este código"
# Observação contínua: oito ferramentas do modelo (sete inspeções e question), consultas fixas do host:
node bin/orus.mjs --project /caminho/do/projeto --read-only --ciclo 900 --tarefa-arquivo /caminho/orus/deploy/tarefa-observacao.txt
# Melhorias contínuas com maior risco: aprova também shell e testes:
node bin/orus.mjs --project /caminho/do/projeto --auto --ciclo 900 --tarefa-arquivo /caminho/orus/deploy/tarefa-melhorias.txt
```

`--ciclo SEGUNDOS` e `--tarefa-arquivo CAMINHO` são exigidos em conjunto; intervalo mínimo 300 s. Caminho da tarefa relativo ao diretório de início da CLI (use absoluto no serviço). Tarefa relida por ciclo: arquivo regular UTF-8, sem symlink/hard link, até 128 KiB e pedido de 24 mil caracteres; não passe pedido posicional junto. Primeiro ciclo começa imediatamente; o seguinte aguarda intervalo integral, sem sobreposição. Contexto novo por ciclo; o host anexa `.orus/estado.json`, que a tarefa deve mandar consultar e comparar com dados atuais.

Erros comuns de API, tarefa e execução são registrados e recuperáveis no ciclo seguinte; não há retry por padrão; o retry de HTTP depende do opt-in `--api-attempts`, descrito acima. Falha de auditoria/armazenamento ou estado inválido interrompe a execução (fail-closed). API em `--auto`/`--ciclo` tem espaçamento mínimo de 1,6 s por processo, além da pausa de ciclo; não coordena instâncias nem garante cota compartilhada.

### Parada de emergência

Crie `<projeto>/.orus/PARAR`. Verificado antes de cada rodada API, ferramenta, consulta de serviço e durante esperas. Qualquer entrada com esse nome, inclusive symlink pendente, solicita parada. Saída **0**, mensagem clara; não apaga o arquivo e não desfaz efeitos já feitos. Desde a 0.2.19, o PARAR também aborta subprocesso em andamento, matando o grupo de processos; a requisição de API em curso é abortada na próxima checagem.

### Auditoria, estado e privacidade

Log JSONL em `<projeto>/.orus/logs/acoes.jsonl`, inclusive ações manuais/negadas. Registra timestamp, ferramenta/evento, args, resultado e aprovação (`manual`, `automatic`, `denied`, `not_required`). Argumentos `content`, `old_text`, `new_text` limitados a 500 caracteres; comandos preservam código/sinal/timeout e últimos 2.000 caracteres de saída. Leituras registram metadados: sem conteúdo de `read_file`, linhas de `read_lines`, snippets de `search_text`, diff de `preview_edit` ou corpo de scripts de `project_info`. Sem dump do ambiente. Segredos conhecidos/padrões comuns são removidos antes de truncar e enviar resultados; ambiente dos processos filhos também filtrado. Não é detector infalível. Desde a 0.2.19 a auditoria registra metadados (tamanho e hash, sem payload integral), com rotação de 5 MiB × 3 arquivos e retenção de relatórios; backups de edição têm poda automática. O log local continua não inviolável.

Estado em `.orus/estado.json`; tentativas concluídas, inclusive erro, status e resumo limitado; não é histórico completo. Relatório UTC em `.orus/relatorios/AAAA-MM-DD-HHMM.md`; mesmo minuto pode substituir arquivo. Backups de edições dedicadas em `.orus/backups`; estado/relatórios por escrita temporária e rename; diretórios operacionais modo 700, arquivos 600, links operacionais rejeitados. Não elimina TOCTOU nem concorrência hostil.

### Homelab somente por opt-in explícito

A observação host ocorre somente em `--read-only --ciclo`, não é escopo padrão. Lê `servicos.txt` e executa consultas fixas por argumentos (sem shell): `/usr/bin/systemctl show --no-pager --property=Id,ActiveState,SubState,Result NOME.service` e `/usr/bin/journalctl --no-pager --output=short-iso --since "15 minutes ago" --lines 50 --unit NOME.service`. Até 20 serviços únicos, um `.service` por linha, arquivo regular sem links até 16 KiB; ignora vazios/comentários; rejeita opções, caminhos, curingas, caracteres shell e templates sem instância. Sem lista válida, não executa comando. O `servicos.txt` real é criado pelo operador a partir do exemplo; nenhum serviço vem habilitado. Sem sudo ou senha; acesso negado ao journal é reportado sem alterar permissões/grupos. Limites de saída e contexto da observação: 64 mil caracteres. Relatórios usam horário UTC.

O observador não libera `run_command`, escrita, `check_syntax` ou `run_tests`; o modelo mantém oito ferramentas read-only (sete inspeções e question, esta sem interação no ciclo). Units em `deploy/`: desde a 0.2.19 são `Type=oneshot` com `--uma-vez`, disparadas por `orus-observa.timer` (30 min, ativar primeiro) e `orus-melhorias.timer` (1 h, `--auto`, não ativar sem revisar relatórios), com teto de heap, `MemoryHigh` e prioridade baixa. Ative os timers, não os services. Caminhos são literais, sem variáveis de ambiente. `deploy/instalar.sh` prepara usuário `orus`, `/opt/orus`, `/etc/orus` e as units sem ativar nada; procedimento em `deploy/LEIA-ME.md`. `--auto` e `--ciclo` recusam rodar como root. O contexto de cada ciclo inclui a data/hora UTC real do host e o método real de coleta.

### Systemd: estado atual

O `deploy/instalar.sh` instala código em `/opt/orus`, projeto em `/srv/orus/projeto`, configuração em `/etc/orus` e as units/timers, criando o usuário dedicado `orus` e sem ativar nada. Atenção: ele apaga e recria `/opt/orus`, então faça backup antes de atualizar; `/etc/orus/orus.env`, tarefas e `servicos.txt` existentes são preservados. `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `ReadWritePaths=/srv/orus/projeto` e `UMask=0077` reduzem permissões; não substituem isolamento de código não confiável. O deploy foi instalado no Zino HD do autor; ative primeiro apenas o `orus-observa.timer`, revise os relatórios e só depois considere o timer de melhorias.

O `deploy/orus.env.exemplo` vira `/etc/orus/orus.env` (root:root, modo `0600`) na instalação; se o arquivo já existe, ele é mantido — atualizar o Orus não exige chave nova. Ele sugere `https://integrate.api.nvidia.com/v1` como base. Não coloque a chave na tarefa, URL ou repositório.

## Limites e validação

Ferramentas dedicadas restringem traversal/caminhos ao projeto e padrões comuns de segredos; `.orus` não é exposto ao modelo. Isso **não** restringe shell. Limites: arquivo UTF-8 128 KiB para leitura integral (`read_lines` lê trechos de arquivos maiores em streaming); pedido 24 mil; contexto local 180 mil caracteres com compactação automática a partir de 60% e orçamento de tokens padrão de 150 mil por pedido; buscas até 2.000 entradas/profundidade 12/4 MiB; processo 60 s/24 mil caracteres, um subprocesso por vez; API 120 s totais/2 MiB; retry HTTP restrito e opt-in, até três tentativas totais, além do failover entre provedores quando configurado. Pedidos, trechos, saídas e logs observados podem ser enviados ao provedor e gerar custo. Não coloque dados confidenciais.

`npm test` usa testes locais, processos triviais e API simulada em localhost: 529 testes na 0.2.21, todos passando como usuário comum. A suíte usa API simulada; a instalação real no Zino HD foi feita, mas o ciclo completo do observador com API real, as permissões reais de journal e as medições de desempenho no hardware ainda estão em validação. Arquivos `TESTES*.txt` guardam evidências históricas de versões anteriores. Consulte [CHANGELOG.md](CHANGELOG.md), [ESPECIFICACAO.md](ESPECIFICACAO.md) e [PLANO-DE-TESTES.md](PLANO-DE-TESTES.md).

`SHA256SUMS` permite conferir a integridade dos arquivos com `sha256sum -c SHA256SUMS`, e `npm test` roda a suíte com o Node instalado. `BUILD-INFO.json` registra versão, bases e catálogo da revisão 0.2.21.

## Distância para o OpenCode

A comparação desta etapa usa a documentação oficial de [permissões](https://opencode.ai/docs/permissions/) e [instruções de projeto](https://opencode.ai/docs/rules/). Duas lacunas práticas ficaram menores: o operador pode bloquear ferramentas ou exigir confirmação mesmo em `--auto`, e as convenções de ORUS.md/AGENTS.md entram no contexto sem depender de o modelo lembrar de lê-las.

O recorte é deliberadamente menor: o OpenCode documenta `allow`/`ask`/`deny`, padrões por comando/caminho e regras por agente; o Orus implementa apenas `ask`/`deny` por ferramenta, sem concessão por arquivo. O OpenCode também documenta instruções globais, herança e arquivos adicionais; o Orus combina somente os dois arquivos da raiz, com limites fixos e opção de desligar. Não há paridade desses sistemas nem promessa de isolamento.

Ainda faltam no Orus Responses API, Anthropic/Gemini nativos, eventos de reasoning e streaming multimodal/áudio, LSP/diagnósticos de linguagem, edição/patch transacional de múltiplos arquivos, integrações MCP, subagentes e pesquisa web. Compactação de contexto e revisão de diff colorida, que faltavam nesta lista, entraram nas 0.2.18 e 0.2.20. Uso de streaming não reduz essas lacunas: token usage só é reportado se o provedor o enviar; não há auto-downgrade. Também faltam avaliação sistemática com provedores reais, tarefas de programação reais de maior duração e medições de desempenho no Zino HD. Estes são próximos degraus possíveis, não recursos entregues nem promessa de desempenho no AMD V160.
