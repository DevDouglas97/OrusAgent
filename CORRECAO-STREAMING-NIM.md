# Orus 0.2.6 — streaming mais tolerante, ferramentas ainda validadas

## O que mudou

A versão 0.2.6 trata campos opcionais enviados como `null` da mesma forma que campos ausentes e aceita `role: "assistant"` redundante antes do encerramento. Isso evita rejeitar atualizações parciais que não acrescentam conteúdo, sem aceitar ferramentas incompletas ou trocar a identidade da mensagem.

O parser anterior falhava imediatamente ao receber `delta.role: null`, `delta.tool_calls: null`, metadados de ferramenta nulos ou uma segunda declaração de role assistant. São rejeições reproduzíveis com fixtures locais; não identificam, sozinhas, qual campo causou a falha no provedor real.

Também foram reforçados dois pontos: `function` em formato array agora é recusado; um evento SSE `event: error` falha mesmo quando o seu `data` parece um chunk vazio ou `[DONE]`. O corpo de erro não aparece na mensagem ao operador.

## Por que essa correção faz sentido

A [referência NVIDIA NIM](https://docs.nvidia.com/nim/large-language-models/latest/api-reference.html) informa que Chat Completions suporta streaming e ferramentas, mostra `stream: true` e remete aos schemas do backend OpenAI-compatible vLLM. Isso não garante cada detalhe do endpoint hospedado ou de todos os modelos.

O [schema público vLLM](https://github.com/vllm-project/vllm/blob/main/vllm/entrypoints/generate/base/protocol.py) define `DeltaMessage.role` e `content` como opcionais/nullables; `DeltaToolCall.id`, `type`, `function` e `DeltaFunctionCall.name`/`arguments` também aceitam ausência/null. A [documentação de streaming OpenAI](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/) descreve deltas parciais, finish_reason null durante a geração, usage e chunks com choices vazio. Estes últimos já eram suportados.

`tool_calls: null` e role assistant repetida são tolerâncias conservadoras de interoperabilidade; não se afirma que a NVIDIA necessariamente as emite. São semanticamente equivalentes à ausência de chamadas e à reafirmação da mesma role, respectivamente.

A [especificação SSE](https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream) permite LF, CRLF, CR, comentários, campos de evento e `data:` multilinha. Exige linha vazia para despachar o evento; EOF não completa um evento pendente. O leitor mantém essa regra, inclusive para `[DONE]`.

## O que continua bloqueado

Nenhuma ferramenta desta resposta é executada antes de `finish_reason` válido e coerente (`stop` sem ferramentas ou `tool_calls` com ferramentas), `[DONE]` delimitado e validação conjunta de todas as chamadas. IDs únicos, nome e argumentos não vazios, JSON objeto, até 16 ferramentas, limite de 2 MiB, timeout e cancelamento/PARAR continuam exigidos. Ao menos uma role assistant explícita permanece obrigatória. Dados semânticos após finish continuam inválidos; deltas apenas null são neutros.

Não há repetição automática, nova tentativa não-stream ou alteração do pedido enviado. Aprovações manuais, ask/deny, plan/read-only, sessões e a TUI continuam com suas políticas. Chamadas que já tenham sido concluídas em rodadas anteriores não são revertidas por uma falha posterior.

Metadados `reasoning`/`reasoning_content` não entram na prévia ou na mensagem retornada pelo parser e nunca viram ferramentas. Isso não acrescenta uma interface de reasoning ou suporte multimodal.

## Como foi testado

Os testes novos usam exclusivamente fixtures sintéticas e transporte mockado/local. Cobrem campos null, role redundante, ferramentas intercaladas por índice, fragmentação UTF-8 em todos os limites de bytes, CR/LF/CRLF, BOM, comentários, usage-only, erro SSE, todos os cortes de uma resposta antes de DONE, tipos malformados, cancelamento e nenhuma execução parcial. Há teste controlado que mantém a conexão aberta e confirma zero execuções até liberar finish + DONE.

Os resultados finais ficam em `TESTES.txt`, `TESTES-TERMINAL.txt` e `BUILD-INFO.json`; o recibo externo de validação registra a repetição no ZIP final extraído e os hashes. A prévia visual histórica `PREVIA-TUI.png` não é uma captura desta revisão.

## Limite importante

O teste real da 0.2.5 foi informado pelo coordenador: não-stream funcionou com uma leitura inofensiva; streaming retornou erro genérico do parser. Não recebemos uma captura bruta do stream dessa falha. Portanto, esta versão corrige incompatibilidades locais verificadas, mas **não está certificada no endpoint real nem demonstra a causa exata da falha anterior**.

Esta revisão não chamou nenhuma API real, não acessou nem copiou chaves/segredos e não operou o Zino-HD. O reteste real de `nvidia/nemotron-3-ultra-550b-a55b` fica pendente de autorização específica ao responsável; `--no-stream` continua disponível como alternativa explícita, sem downgrade automático.
