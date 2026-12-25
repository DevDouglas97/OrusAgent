# Validação local — Orus 0.2.11

**Fase 1 em andamento; fase 2 não iniciada.**

- Suíte fonte: 398/398 testes aprovados; zero falhas, cancelamentos ou skips.
- Terminal: 28/28 cenários PTY reais aprovados.
- Runtime: v24.19.0 em Linux. Node 22 não reexecutado nesta revisão.
- Catálogo: 15 ferramentas, 9 em somente leitura; descritores idênticos à base 0.2.10.
- Nenhuma API real, credencial ou acesso ao Zino-HD.
- Tarefas reais de média complexidade executadas nesta revisão: zero; critério de 20 permanece aberto.

Os testes locais incluem parser, recuperação após releitura, bloqueio de contorno, limite de tentativas, evidência pós-commit, falha de API, narrativa falsa e CLI JSON/SSE com servidor local. Não comprovam compatibilidade real do modelo. Consulte FASE1-0.2.11.md, TESTES.txt e TESTES-TERMINAL.txt.

A validação independente da extração e do ZIP consta no relatório externo desta entrega; os logs internos acima são da árvore fonte.
