# Orus 0.2.9 — validação local

## Resultado

**334 de 334 testes passaram com Node.js 22.22.1**, sem falhas, cancelamentos ou testes ignorados. A cobertura adicional de terminal pseudo-TTY real passou em **14 de 14 cenários**: sete com `patch` e sete com `patch_bytes`. Evidências: `TESTES.txt` e `TESTES-TERMINAL.txt`.

O catálogo offline confirma **15 ferramentas em build e 9 em read-only**. Os 14 descritores completos de ferramentas não afetadas são idênticos aos da 0.2.8. Somente o schema de parâmetros de `preview_patch` foi ampliado. `apply_patch`, parser estrito, escritor atômico, política, sessões, question e streaming não foram alterados. A mudança de TUI limita-se ao número de versão padrão; preto/dourado e restauração foram verificados em PTY.

## O que os testes cobrem

Os dois nomes de entrada preservam o mesmo texto estrito e são mutuamente exclusivos. Testes com SSE simulado verificam canonical/alias, ausente, vazio, whitespace, não string, base64 inválido, envelope malformado, campos desconhecidos, ambos os nomes, alvos duplicados e chaves JSON de topo duplicadas, inclusive escapes. Chamadas inválidas não obtêm token de prévia e não gravam arquivo de projeto, backup ou histórico nem pedem aprovação de escrita. A auditoria operacional continua permitida, mas persiste somente metadados de entrada, sem corpos ou diff completo.

O cenário médio roda duas vezes, uma por nome de campo: SSE fragmentado, leitura, alteração de três arquivos em três aprovações manuais distintas, continuidade com status parcial, execução real dos cinco testes de carrinho e undo/redo individual. São respostas de modelo simuladas, sem tráfego para NVIDIA.

A suíte herdada mantém cobertura de permissões, plan/read-only, PARAR, conflitos, revalidação de snapshots antes/depois da aprovação, falhas pré/pós-commit, consumo de tokens, continuidade, sessões, question, streaming, cancelamento e sanitização.

No PTY real, `sim`, negação, resposta vazia, EOF, interrupção, conflito e PageUp/resize verificam aprovação manual mesmo em auto, diff, conteúdo dos dois alvos, histórico, cores e restauração de cursor/tela.

## Limites importantes

Na 0.2.8, o log transformava `patch` em um contador `patch_bytes`. O nome antigo no log **não prova** qual argumento veio do modelo. A nova auditoria registra `input_field` explicitamente. O alias é uma melhoria de compatibilidade controlada, não prova a causa anterior nem garante aceitar patches malformatados de um provedor.

Nenhuma API real, segredo, acesso ao Zino-HD, instalação ou início de systemd foi utilizado nesta etapa. O reteste NVIDIA fica com o coordenador. Node 24, Windows e hardware/ISA do Zino não foram certificados.

Mantidos os limites de segurança: Linux-only, um escritor, aprovação por arquivo, sem transação multifarquivo, aprovação em lote, rollback global, journal durável ou lock multiprocesso. Interrupções exigem inspeção do estado atual.

O pacote final recebe manifesto SHA-256 e checksum externo. A repetição da suíte e do PTY após extrair o ZIP será registrada no relatório externo `VALIDACAO-Orus-v0.2.9.md`; este arquivo interno registra a validação da árvore fonte.
