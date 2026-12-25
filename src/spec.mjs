// /especificar (0.2.20): especificação determinística e offline a partir do
// pedido. Nenhuma chamada de API, nenhum token gasto; o modelo depois executa
// etapa por etapa com os critérios de aceite como contrato.
export function buildSpecification(request) {
  const text = String(request ?? '').trim().replace(/\s+/g, ' ');
  if (!text) throw new Error('Use /especificar <pedido> (opcional: /especificar --salvar <pedido>).');
  const lower = text.toLowerCase();
  const kind = /corrig|bug|erro|falha|quebr/.test(lower) ? 'correção'
    : /refator|limpar|organizar|renomear/.test(lower) ? 'refatoração'
    : /teste|cobertura/.test(lower) ? 'testes'
    : 'funcionalidade';
  const stages = [
    ['Entender', 'Ler só os arquivos/trechos relevantes (busca antes de abrir arquivo grande) e resumir o estado atual em 3–5 linhas. Nenhuma escrita nesta etapa.'],
    ['Reproduzir/confirmar', kind === 'correção'
      ? 'Reproduzir o problema com o menor caso possível e registrar a evidência (saída, erro, arquivo/linha).'
      : 'Confirmar o comportamento atual e onde a mudança se encaixa, sem alterar nada ainda.'],
    ['Implementar o menor passo', 'Uma mudança pequena e verificável por vez, preferindo replace_text; patch só para vários trechos/arquivos. Sem dependência nova sem declarar no package.json; evitar pacote nativo no Zino-HD.'],
    ['Verificar', 'node --check do host nos JS alterados, suíte do projeto se houver, imports conferidos contra o package.json e nenhum segredo literal novo.'],
    ['Relatar', 'Resumo com arquivos gravados, o que foi verificado, o que não foi e o próximo passo. Escrita confirmada não é tarefa concluída.'],
  ];
  return [
    `# Especificação — ${text}`,
    '',
    `Tipo provável: ${kind}. Gerada localmente pelo Orus (sem API, sem gastar token). Execute uma etapa por vez e só avance com o critério de aceite cumprido.`,
    '',
    '## Objetivo',
    text,
    '',
    '## Etapas',
    ...stages.flatMap(([title, body], i) => [`### ${i + 1}. ${title}`, body, '']),
    '## Critérios de aceite',
    '- [ ] O objetivo acima funciona no caso principal descrito.',
    '- [ ] Sintaxe verificada pelo host nos arquivos JS alterados.',
    '- [ ] Testes do projeto executados (ou ausência registrada explicitamente).',
    '- [ ] Todo import novo tem dependência declarada no package.json; nenhum pacote nativo novo sem justificativa.',
    '- [ ] Nenhum segredo/senha literal novo; configuração sensível via variável de ambiente.',
    '- [ ] Mudança pequena, revisável, sem tocar arquivos fora do objetivo.',
    '',
    '## Fora de escopo',
    '- Qualquer coisa não descrita no objetivo; pesquisa web; dependências novas não declaradas.',
    '',
    '## Riscos e limites',
    '- Hardware alvo modesto (Zino-HD, 5 GB RAM): evitar dependência que compila e processo pesado.',
    '- Se uma etapa falhar duas vezes do mesmo jeito, parar, reler o trecho e mudar a estratégia em vez de insistir.',
    '',
  ].join('\n');
}
