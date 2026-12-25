#!/bin/sh
# Instala o Orus como serviços systemd. NÃO ativa nem inicia nenhum serviço.
# Uso: sudo sh deploy/instalar.sh   (a partir de uma cópia do pacote, fora de /opt/orus)
set -eu

fail() { echo "instalar.sh: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "execute com sudo."

SRC=$(cd "$(dirname "$0")/.." && pwd)
DEST=/opt/orus
PROJ=/srv/orus/projeto
CONF=/etc/orus
NODE=/usr/bin/node

[ "$SRC" != "$DEST" ] || fail "execute a partir de uma cópia fora de $DEST."
[ -x "$NODE" ] || fail "Node não encontrado em $NODE. Instale o Node 22+ (apt/NodeSource) ou ajuste ExecStart nas units."
MAJOR=$("$NODE" -p 'process.versions.node.split(".")[0]')
[ "$MAJOR" -ge 22 ] 2>/dev/null || fail "Node $MAJOR encontrado; é necessário 22 ou mais novo."

if ! id orus >/dev/null 2>&1; then
  useradd --system --home-dir /srv/orus --shell /usr/sbin/nologin orus
fi
# Leitura de journal para o observador; concede acesso a todos os logs do sistema (aceitável no homelab).
usermod -aG systemd-journal orus

# Código: pertence ao root e não é gravável pelo usuário orus.
rm -rf "$DEST"
mkdir -p "$DEST"
cp -a "$SRC/bin" "$SRC/src" "$SRC/package.json" "$DEST/"
chown -R root:root "$DEST"
# Código legível pelo usuário orus mesmo se a extração do zip veio com umask
# restritivo (cp -a preserva os modos da origem); escrita continua só do root.
chmod -R a+rX,go-w "$DEST"

# Projeto de trabalho: único caminho gravável pelo serviço.
mkdir -p "$PROJ" "$CONF"
chown orus:orus /srv/orus "$PROJ"
chmod 750 /srv/orus "$PROJ"
if [ ! -f "$PROJ/servicos.txt" ]; then
  install -m 0640 -o orus -g orus "$SRC/deploy/servicos.txt.exemplo" "$PROJ/servicos.txt"
fi

# Tarefas e segredos: somente root escreve.
[ -f "$CONF/observacao.txt" ] || install -m 0644 -o root -g root "$SRC/deploy/tarefa-observacao.txt" "$CONF/observacao.txt"
[ -f "$CONF/melhorias.txt" ] || install -m 0644 -o root -g root "$SRC/deploy/tarefa-melhorias.txt" "$CONF/melhorias.txt"
if [ ! -f "$CONF/orus.env" ]; then
  install -m 0600 -o root -g root "$SRC/deploy/orus.env.exemplo" "$CONF/orus.env"
  echo "Criado $CONF/orus.env: preencha ORUS_API_KEY e ORUS_MODEL antes de ativar."
fi
chown root:root "$CONF/orus.env"
chmod 0600 "$CONF/orus.env"

install -m 0644 -o root -g root "$SRC/deploy/orus-observa.service" /etc/systemd/system/orus-observa.service
install -m 0644 -o root -g root "$SRC/deploy/orus-melhorias.service" /etc/systemd/system/orus-melhorias.service
install -m 0644 -o root -g root "$SRC/deploy/orus-observa.timer" /etc/systemd/system/orus-observa.timer
install -m 0644 -o root -g root "$SRC/deploy/orus-melhorias.timer" /etc/systemd/system/orus-melhorias.timer
systemctl daemon-reload
systemd-analyze verify /etc/systemd/system/orus-observa.service /etc/systemd/system/orus-melhorias.service \
  || echo "Atenção: systemd-analyze reportou avisos; revise antes de ativar."

cat <<MSG

Instalação concluída. Nada foi ativado.

Próximos passos:
  1. Edite $CONF/orus.env (ORUS_API_KEY e ORUS_MODEL).
  2. Edite $PROJ/servicos.txt com nomes .service reais, um por linha.
  3. Revise $CONF/observacao.txt e $CONF/melhorias.txt.
  4. Ative só a observação:   sudo systemctl enable --now orus-observa.timer
  5. Relatórios em $PROJ/.orus/relatorios. Logs: journalctl -u orus-observa -n 100
  6. Para parar a qualquer momento: touch $PROJ/.orus/PARAR
  7. Melhorias (--auto) só depois de bons relatórios: sudo systemctl enable --now orus-melhorias.timer
MSG
