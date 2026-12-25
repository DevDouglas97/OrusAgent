# Orus 0.2.12: Fase 1 ainda em andamento

Esta entrega integra retry, backoff e cancelamento. Não encerra a Fase 1, não inicia a Fase 2 e não acessa nem modifica o Zino-HD. A base 0.2.11 foi preservada em seu diretório original.

## O que mudou

O módulo `src/retry.mjs` recebe uma operação e opções: `attempts` (3), `baseDelayMs` (100), `maxDelayMs` (3000), `shouldRetry`, `sleep` e `signal`. O contador começa em 1; o teto se aplica às esperas exponenciais. Cancelamento não é falha recuperável. O módulo rejeita rapidamente quando o sinal é abortado; uma operação arbitrária só interrompe seu trabalho interno se cooperar com o sinal. Não há rollback de efeitos já produzidos.

Na API, `--api-attempts N` aceita de 1 a 3 tentativas totais e usa 1 por padrão. A escolha explícita de 2 ou 3 permite reenviar apenas HTTP 429, 502, 503 e 504, com esperas de 1,6 e 3,2 segundos. O tempo máximo da API cobre todas as tentativas e as esperas. Nenhuma ferramenta local é repetida pelo retry.

Erros de rede sem resposta HTTP, timeout, JSON inválido, falha de leitura ou stream parcial não são repetidos: não é possível provar que o servidor não processou a primeira chamada. Mesmo nas respostas HTTP elegíveis não há garantia de idempotência ou ausência de cobrança duplicada. Retry-After não é interpretado nesta revisão. O opt-in não resolve falta de saldo, modelo indisponível ou uma tarefa que o modelo não conseguiu completar.

## Como usar

```sh
node bin/orus.mjs --project /caminho/do/projeto --api-attempts 3 "Analise os testes deste projeto"
```

Mantenha as variáveis de API fora dos arquivos do projeto. Continuam valendo as confirmações de escrita/processos e a aprovação manual por arquivo de patch, inclusive em modo automático. Ctrl+C, timeout e `.orus/PARAR` cancelam também a espera entre chamadas.

## O que ainda falta

A tarefa real 4/20 havia produzido um utilitário de retry em projeto descartável; a atualização do README e a revalidação completa do exercício ficaram pendentes após erro de API. Esta integração e seus testes locais não transformam esse resultado parcial em tarefa concluída. Não há nova contagem certificada das 20 tarefas nesta entrega.

Continuam necessários os critérios de [FASE1-0.2.11.md](FASE1-0.2.11.md): tarefas reais de média complexidade com o modelo selecionado, alterações e testes conferidos por evidências, recuperação limitada de erros e ausência de falso relato de sucesso. Nenhum exercício simulado deve ser contado como uma dessas tarefas reais.

Os resultados reproduzíveis desta release estão em [VALIDACAO-0.2.12.md](VALIDACAO-0.2.12.md). Documentos anteriores são evidência histórica das respectivas versões, não validações da 0.2.12.
