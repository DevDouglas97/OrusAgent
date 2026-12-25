# Operação no homelab (Orus 0.2.21)

Dois serviços, separados de propósito:

| Unit | Modo | Padrão | Quando usar |
|---|---|---|---|
| `orus-observa.timer` → service oneshot | `--read-only --uma-vez`, a cada 30 min | ativar o timer | sempre, para ver o estado dos serviços |
| `orus-melhorias.timer` → service oneshot | `--auto --uma-vez`, a cada 1 h | **não ativar** | só depois de relatórios de observação corretos por algumas semanas |

## Instalação

```sh
sudo sh deploy/instalar.sh
sudo nano /etc/orus/orus.env          # ORUS_API_KEY e ORUS_MODEL
sudo nano /srv/orus/projeto/servicos.txt   # um .service por linha
sudo systemctl enable --now orus-observa.timer
```

O script não ativa nada, só copia arquivos, cria o usuário `orus` e confere a sintaxe das units. Atenção: ele apaga e recria `/opt/orus` — faça backup antes de atualizar. `/etc/orus/orus.env`, tarefas e `servicos.txt` existentes são preservados, então atualizar não exige chave nova. Ative os timers, não os services.

## Parar

- Imediato, sem reiniciar o serviço: `touch /srv/orus/projeto/.orus/PARAR` (o ciclo sai com código 0 e não é reiniciado).
- Definitivo: `sudo systemctl disable --now orus-observa.timer` (ou `orus-melhorias.timer`).

## Onde ver o resultado

- Relatórios: `/srv/orus/projeto/.orus/relatorios/`
- Ações do agente: `/srv/orus/projeto/.orus/logs/acoes.jsonl`
- Estado entre ciclos: `/srv/orus/projeto/.orus/estado.json`
- Saída do serviço: `journalctl -u orus-observa -n 100`

## Limites conhecidos

- `--auto` não é isolado: comandos e testes rodam com as permissões do usuário `orus`.
- Sem `systemd-journal`, os logs aparecem como não verificáveis nos relatórios.
- Logs e saídas são enviados ao provedor da API. Não use dados sensíveis no plano gratuito.
- Testes automatizados foram rodados no pacote de origem; o comportamento real do systemd e da API precisa ser confirmado no host.

## Checagens sem API (0.2.14)

- Antes de ativar: `node bin/orus.mjs --project /srv/orus/projeto --verificar-homelab` (sem API, sem criar `.orus`). Mostra falhas e avisos; a chave aparece só como tamanho.
- Depois de cada ciclo: `node bin/orus.mjs --project /srv/orus/projeto --relatorios --limite 5` lista os relatórios e os alertas registrados. Alertas não dependem do modelo: serviço fora de `active`, `Result` diferente de `success` e falhas de `systemctl`/`journalctl`.
- Cada relatório termina com a seção "Dados do host", gerada pelo código. Se a narrativa do modelo divergir dela, vale a seção do host.
