# Orus 0.2.10 — validação local

## Resultado

**372 de 372 testes passaram com Node.js 22.22.1**, sem falhas, cancelamentos ou testes ignorados. Os **28 de 28 cenários PTY reais** também passaram: sete cenários para cada combinação de nome do argumento e presença/ausência do LF final. Evidências completas: `TESTES.txt` e `TESTES-TERMINAL.txt`.

O catálogo offline continua com 15 ferramentas em build e no máximo 9 em read-only/plan. Os 14 descritores completos não afetados são idênticos aos da 0.2.9. Em `preview_patch`, mudaram apenas descrições: estruturas, tipos, campos, exclusividade e regras de schema são iguais.

## Cobertura adicional

Testes verificam equivalência dos envelopes com/sem LF final, preservação do conteúdo, linhas vazias de Add, preservação de LF em Update, limites e rejeição conservadora de entradas malformadas. Exemplos publicados passam pelo parser. O diagnóstico de envelope informa somente categorias/booleano, sem ecoar corpo ou nomes privados.

Integrações com SSE simulado verificam recusa, mensagem acionável, correção explícita pelo modelo simulado, prévia sem escrita e aplicação manual. Não há novo retry automático de rede. O cenário médio de três arquivos roda quatro vezes, cobrindo os dois campos e ambas as terminações; cada cenário executa de verdade os cinco testes locais do exercício e verifica undo/redo.

A validação PTY real cobre sim, negação, resposta vazia, EOF, interrupção, conflito e PageUp/resize, incluindo aprovação manual mesmo em auto, diff completo, conteúdo dos alvos, histórico, preto/dourado e restauração do terminal.

A suíte herdada mantém permissões, read-only, PARAR, snapshots, revalidação, conflitos, falhas pré/pós-commit, continuação de uso único, sessões, question, streaming e sanitização.

## Limites importantes

O erro NVIDIA anterior confirma argumento `patch` string recusado pelo envelope; o corpo não foi preservado. A incompatibilidade sem LF final foi reproduzida e corrigida, mas **não está comprovado que causou a falha real**. Não se declara o modelo NVIDIA certificado com base em simulações.

Nenhuma API real, segredo, acesso ao Zino-HD, instalação ou inicialização de systemd foi utilizada nesta etapa. O coordenador fará o teste real autorizado com `nvidia/nemotron-3-ultra-550b-a55b` em dados descartáveis. Node 24, Windows e hardware/ISA do Zino não foram certificados.

Mantidos os limites: escritor Linux-only, um escritor por vez, aprovação individual, sem transação multifarquivo, aprovação em lote, rollback global, journal durável ou lock multiprocesso.

O pacote inclui manifesto SHA-256 e checksum externo. A repetição da suíte e do PTY após extração do ZIP será registrada no relatório externo `VALIDACAO-Orus-v0.2.10.md`; este documento registra a árvore fonte.
