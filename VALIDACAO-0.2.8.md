# Validação local — Orus 0.2.8

300 de 300 testes passaram no código final, sem falhas, cancelamentos ou testes ignorados, com Node.js 22.22.1 e biblioteca padrão. Consulte TESTES.txt.

O cenário de média complexidade cobre um carrinho com validação de valores inteiros, desconto, frete e imutabilidade; atualiza código, adiciona testes e documentação em três commits individualmente aprovados. O protocolo usa fetchImpl sintético com fragmentos SSE e o identificador escolhido no payload; os cinco testes do projeto temporário são realmente executados. São sete rodadas de protocolo, não sete chamadas reais à NVIDIA.

Foram verificados conflitos, stop e negação entre arquivos, falhas de backup, avisos pós-commit, falha de auditoria, undo/redo, permissões, consumo/expiração/concorrência de tokens e TUI com streams TTY simulados. Os 15 schemas de parâmetros são idênticos aos da 0.2.7; os 13 primeiros descritores completos não mudaram. O catálogo offline confirma 15 ferramentas em build e 9 em read-only.

Não houve API externa, leitura/uso de credenciais, systemd ou acesso ao Zino-HD. Não se certifica Node 24 nem outro sistema operacional. A revisão externa de segurança não encontrou um bug concreto novo dentro das garantias declaradas.

A alternativa conservadora mantém um arquivo por aprovação: continuação em memória, status parcial explícito e revalidação de todos os alvos. Não há aprovação em lote, journal durável, rollback global, lock entre processos ou atomicidade multifarquivo. Após crash, inspecione arquivos/backups e gere uma nova prévia.

Este registro faz parte do ZIP; a confirmação da extração e repetição da suíte sobre o ZIP final, juntamente com seu checksum, fica no relatório externo VALIDACAO-Orus-v0.2.8.md.
