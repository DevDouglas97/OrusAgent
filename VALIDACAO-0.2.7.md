# Orus 0.2.7 — validação da versão

**277 testes Node passaram; zero falhas, cancelamentos ou testes ignorados.** Runtime usado: Node.js 22.22.1 no Sandbox Linux. Também passaram **7 cenários em PTY real**: aprovar, negar, Enter vazio, EOF, Ctrl+C, conflito durante confirmação e navegação/redimensionamento. Sem chamadas à API NVIDIA ou acesso ao Zino-HD.

## O que mudou

`preview_patch` aceita uma proposta Add/Update para vários arquivos e apresenta o diff completo. `apply_patch` aplica **somente um alvo**, sempre com aprovação manual, mesmo em `--auto`. Esta é a alternativa conservadora prevista: não há transação multifarquivo nem alegação de paridade completa com OpenCode. O catálogo é 15/9 (build/plan-read-only); os 13 schemas anteriores foram comparados diretamente à 0.2.6 e permanecem idênticos.

## Proteções verificadas

Testes cobrem parsing estrito, contexto ambíguo, formato inválido, travessia de caminhos, alvos duplicados, controles de terminal, binários, caminhos sensíveis e links; prévia integral sem truncamento; aprovação/negação, consumo de prévia e políticas individuais/wildcard; `--auto` sem contornar `deny`; bloqueio plan/read-only; conflitos antes e depois da aprovação; validação de outros alvos não escolhidos; staging, backups e modos de arquivo; falhas injetadas antes do commit e limpeza; undo/redo e invalidação do redo; CLI sem TTY e confirmação na TUI.

Rollback de transação multifarquivo não é alegado nem necessário neste desenho: nenhuma chamada publica vários alvos. Os testes de falha verificam que a preparação é descartada e o destino permanece intacto. Update publica por um único rename; Add publica sem sobrescrever um destino surgido depois. Os demais alvos ficam intocados.

## Evidências e reprodução

- `TESTES.txt`: saída completa da suíte final, 277/277.
- `TESTES-TERMINAL.txt`: 7/7 cenários PTY real, sem API externa.
- `test/patch-*.test.mjs`: testes novos de parser, escrita, integração, privacidade, políticas e TUI.
- `scripts/validate-patch-pty.py`: smoke adicional reproduzível; Python é ferramenta de validação, não dependência do aplicativo.
- `REPRODUCAO-LOCAL.txt`: comandos; `BUILD-INFO.json`: proveniência; `SHA256SUMS`: integridade interna.

A conferência da extração final do ZIP é registrada no recibo externo entregue junto ao pacote.

## Limites importantes

O novo escritor é Linux-only, exige `/proc/self/fd` e diretórios de destino existentes; não cria diretórios do projeto. Não aceita deletes/moves/renames, CRLF, binários ou hunks de inserção/remoção puras. Detalhes em `PATCHES-0.2.7.md`.

Não oferece transação de projeto, lock entre processos, isolamento de shell, garantia contra concorrência hostil na janela final de sistema ou durabilidade transacional em queda de energia. Uma falha de auditoria depois da publicação não desfaz o arquivo. As salvaguardas e limitações anteriores de sessões, contexto, observação e streaming continuam.

Streaming/protocolo foi exercitado por mocks locais. Não houve reteste real NVIDIA nesta revisão; o teste bem-sucedido de streaming da 0.2.6 foi informado pelo coordenador. Sem validação de hardware, instalação de serviço, Windows/macOS ou benchmark de competitividade.
