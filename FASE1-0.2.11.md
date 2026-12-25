# Orus 0.2.11: primeira fase ainda aberta

Esta entrega melhora a confiabilidade do ciclo de programação observado na 0.2.10. Não declara a fase 1 concluída e não inicia a fase 2. O Zino-HD não foi acessado, instalado, testado ou modificado.

## O problema tratado

No teste real anterior, o modelo conseguiu propor um arquivo novo, mas repetiu hunks inválidos de README até esgotar rodadas. Não houve gravação nesse teste. Melhorar apenas o prompt não impedia essa repetição.

Agora há controle no host. O texto de um patch já recusado é identificado por hash e não volta a executar preview_patch no mesmo pedido, mesmo alternando patch e patch_bytes. Tentativas bloqueadas também contam para o orçamento: três recusas consecutivas ou cinco ao todo interrompem o pedido, antes de executar ferramentas posteriores da mesma rodada. Uma prévia válida zera somente a contagem consecutiva; não apaga o histórico de recusas.

## Como recuperar sem contornar a revisão

Após recusa, use read_file/read_lines para conferir o conteúdo literal e reconstrua o patch. Os diagnósticos de contexto ausente, ambiguidade e ordem/sobreposição orientam essa releitura sem ecoar o conteúdo recusado. Nenhum espaço, escape, hunk ou contexto é ajustado automaticamente.

Durante a recuperação, processos, apply_patch e escrita direta são bloqueados. Uma prévia válida permite apply_patch e testes/sintaxe, sujeitos às aprovações anteriores. write_file, replace_text e run_command continuam bloqueados até o fim desse pedido, para que uma prévia de outro arquivo não libere escrita sem revisão. A restrição é por pedido, não um modo permanente. Não se remove aprovação individual, consumo de token, continuidade, revalidação ou proteção de caminhos.

Uma recusa pode exigir dividir o pedido ou intervenção do operador; parar com diagnóstico é preferível a girar indefinidamente. Este controle contém falhas, mas não prova que o modelo conseguirá produzir o patch correto.

## Relato sustentado por evidências

O REGISTRO LOCAL é produzido pelo programa, não pelo modelo. Lista escritas confirmadas e pendências das prévias observadas. Os testes são registrados por alvo e chamada, com código, resultado, timeout/truncamento e marcação de desatualização após escrita ou shell. Um teste posterior aprovado não remove o registro de outro que falhou. Sintaxe não é tratada como teste funcional. Shell não certifica testes pelo conteúdo de sua saída.

O retorno de runTask contém evidence e status. status=reported significa somente que foi produzido um relato, não que o objetivo foi cumprido. status=incomplete indica recuperação de patch pendente: a resposta confirmada substitui a narrativa final por aviso, e o CLI avulso sai com erro. modelText preserva a narrativa não certificada para consumidores que precisem dela; text inclui o registro do host. O histórico final recebe o relato do host, não o falso sucesso suprimido. Em streaming, o texto já exibido continua identificado como prévia; o host publica o resultado incompleto ao finalizar.

Em erro de API, contexto ou limite de rodadas, o erro também carrega evidence e o registro de escritas já confirmadas. Falha de auditoria após commit não é tratada como ausência de escrita nem repetida automaticamente. Não há rollback global.

## Compatibilidade local

A revisão também corrige uma falha reproduzida de readline no Node 24: historySize passou a ser somente leitura. O histórico de entrada é desativado na criação da interface; o histórico visual saneado permanece. O runtime usado nesta revisão é Node 24.19.0 em Linux. Node 22 não foi reexecutado nesta revisão, embora a base tenha sido validada nele. Não se declara suporte validado a Windows ou ao hardware do Zino-HD.

Os schemas e descrições das 15 ferramentas permanecem iguais aos da 0.2.10. Não há nova dependência npm, runtime empacotado, serviço instalado, segredo acessado nem chamada à API real.

## O que ainda falta para concluir a fase 1

O critério continua sendo 20 tarefas reais de média complexidade em projetos descartáveis, com o modelo selecionado, sem ciclos intermináveis nem falso relato de sucesso. Os testes automatizados locais e os exercícios com servidor simulado não contam como essas 20 tarefas. Esta entrega acrescenta zero tarefas reais ao critério; o resultado real anterior da 0.2.8 continua histórico, não revalidado na 0.2.11.

O coordenador deve primeiro repetir o caso que falhou na 0.2.10 com nvidia/nemotron-3-ultra-550b-a55b: leitura de arquivos atuais, prévia para arquivo novo e atualização do README, aprovação manual de cada alvo, uso correto de next_preview_id e execução dos cinco testes autorizados. Conferir bytes dos arquivos e evidências do host, não apenas a narrativa. Se houver recusa, verificar releitura/correção ou parada limitada sem escrita indevida. Não repetir commits confirmados após resposta ambígua.

Depois, manter um registro individual das 20 tarefas com objetivo, plano, arquivos inspecionados, revisão/aprovação, alterações confirmadas, testes realmente executados, pendências, rodadas e conclusão conferida. Variar criação e atualização multifarquivo, refatoração com testes, erro deliberado, recusa humana, conflito externo e recuperação após hunk inválido. Apenas tarefas reais bem avaliadas contam para a decisão de encerramento; falhas exigem correção e nova validação.

## Limites que permanecem

O registro não interpreta semanticamente a correção do código nem valida automaticamente o objetivo do usuário. Fora do caso explícito de recuperação pendente, não existe verificador geral de toda afirmação da narrativa do modelo. Os alvos pendentes são observações de planos em memória, não inventário infalível do projeto; prévias substituídas/expiradas podem permanecer listadas conservadoramente. Alterações externas ao Orus ou produzidas por código de testes não são rastreadas integralmente, e testes/shell não são isolados. As proteções não garantem resistência a todos os comportamentos de código arbitrário aprovado.

Sem transação multifarquivo, journal durável, lock entre processos ou garantia de recuperação de crash. Use um único escritor. Após interrupção, confira o estado atual antes de nova prévia. O limite geral de rodadas continua valendo para outros loops; esta revisão trata especificamente a recuperação de preview_patch.
