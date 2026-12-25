# Validação do Orus 0.2.12

## Resultado local

- Suíte completa: **424/424 testes aprovados em Node 22.22.1** e **424/424 em Node 24.19.0**, sem falhas, cancelamentos ou testes ignorados.
- Retry: 17 testes do utilitário e 9 de integração HTTP, incluídos no total acima.
- Sintaxe de todos os módulos de src, bin e test verificada com Node 24.
- Terminal real (PTY), com API local simulada: **28/28 cenários aprovados**, usando Node 22.
- Descritores das 15 ferramentas e do catálogo somente leitura idênticos aos da 0.2.11. A alteração de versão no envelope do catálogo é intencional.
- Base original 0.2.11 conferida por hashes de todos os arquivos e preservada.

Os testes cobrem cancelamento antes do início e durante operação/espera, backoff limitado, opções inválidas, HTTP elegíveis, limite de tentativas, ferramentas anunciadas, erros sem retry, corpo quebrado, SSE interrompido, parada e timeout global. Cada teste verifica um comportamento delimitado; não é certificação geral de código ou hardware.

## Pacote

O ZIP inclui a pasta `orus/`, fontes, testes, documentação, metadados `BUILD-INFO.json` e manifesto `SHA256SUMS`. As saídas completas desta revisão são `TESTES.txt`, `TESTES-NODE24.txt` e `TESTES-TERMINAL.txt`; outros registros versionados são históricos. A validação pós-extração é registrada externamente junto ao ZIP, para não alterar o pacote após testar seus bytes.

## Limites importantes

Não houve chamada real à API NVIDIA nem acesso a credenciais nesta revisão. Não houve acesso, comandos remotos, instalação ou teste no Zino-HD. Nenhuma dependência npm ou runtime foi adicionado. O teste real 4/20 continua parcial: atualizar a documentação deste pacote não equivale a completar o exercício original pelo agente e modelo selecionado. A Fase 1 continua aberta e a Fase 2 não começou.

Retry da API é opt-in (`--api-attempts 2` ou `3`), somente em HTTP 429/502/503/504 antes de consumir a resposta. Não repete erros de transporte, respostas parciais nem ferramentas locais. O provedor não oferece nesta implementação garantia de idempotência/cobrança única, e Retry-After não é interpretado.
