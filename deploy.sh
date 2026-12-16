#!/usr/bin/env bash
#
# Nahrá kvíz na server a spustí ho v Dockeri.
#
#   ./deploy.sh                      # nasadí kód (dáta na serveri nechá tak)
#   ./deploy.sh --check              # nič nemení, len overí, či je server pripravený
#   ./deploy.sh --with-db            # + prvý raz nahrá kvízy z tohto počítača
#   ./deploy.sh --force-db           # prepíše aj databázu, ktorá tam už je
#   ./deploy.sh --domain kvizy-u-esport.online        # HTTPS cez vlastný Caddy
#   ./deploy.sh --domain-http kvizy-u-esport.online   # doména bez certifikátu
#   ./deploy.sh --behind-proxy kvizy-u-esport.online  # doménu rieši cudzia proxy
#   ./deploy.sh --cf-tunnel kvizy-u-esport.online --token <token>
#   SERVER=user@1.2.3.4 ./deploy.sh  # iný server
#   SSH_JUMP=login@brana ./deploy.sh # skok cez medzistroj, keď je server
#                                    # dostupný len zvnútra siete
#
# Spúšťa sa z Windowsu v Git Bash aj z Linuxu. Potrebuje len ssh, tar a prístup
# cez kľúč. Na serveri musí byť Docker; ak nie je, skript to povie a skončí.
#
# Čo robí:
#   1. zabalí projekt (bez node_modules, .git a lokálnej databázy),
#   2. pošle ho cez ssh do ~/kviz na serveri,
#   3. prvý raz vytvorí .env s náhodným heslom admina a vypíše ho,
#   4. nastaví doménu, ak je zadaná,
#   5. postaví image a reštartuje kontajner,
#   6. počká, kým appka odpovie.
#
# Dáta (databáza, nahraté obrázky) sú v Docker volume `kviz_quiz-data`
# a redeploy sa ich nedotkne.

set -euo pipefail

CHECK_ONLY=0
WITH_DB=0
FORCE_DB=0
DOMAIN=""
DOMAIN_SCHEME=""
MODE="caddy"                        # caddy | http | external | tunnel
CF_TOKEN="${CF_TUNNEL_TOKEN:-}"

while [ $# -gt 0 ]; do
    case "$1" in
        --check)    CHECK_ONLY=1 ;;
        --with-db)  WITH_DB=1 ;;
        --force-db) WITH_DB=1; FORCE_DB=1 ;;
        --domain)
            shift; DOMAIN="${1:-}"; DOMAIN_SCHEME="https"; MODE="caddy"
            [ -n "$DOMAIN" ] || { echo "--domain potrebuje názov domény" >&2; exit 1; } ;;
        --domain-http)
            shift; DOMAIN="${1:-}"; DOMAIN_SCHEME="http"; MODE="http"
            [ -n "$DOMAIN" ] || { echo "--domain-http potrebuje názov domény" >&2; exit 1; } ;;
        --behind-proxy)
            shift; DOMAIN="${1:-}"; DOMAIN_SCHEME="https"; MODE="external"
            [ -n "$DOMAIN" ] || { echo "--behind-proxy potrebuje názov domény" >&2; exit 1; } ;;
        --cf-tunnel)
            shift; DOMAIN="${1:-}"; DOMAIN_SCHEME="https"; MODE="tunnel"
            [ -n "$DOMAIN" ] || { echo "--cf-tunnel potrebuje názov domény" >&2; exit 1; } ;;
        --token)
            shift; CF_TOKEN="${1:-}" ;;
        -h|--help)
            awk 'NR>1 && /^#/ { sub(/^# ?/, ""); print; next } NR>1 { exit }' "$0"
            exit 0 ;;
        *) echo "Neznámy prepínač: $1" >&2; exit 1 ;;
    esac
    shift
done

SERVER="${SERVER:-fhalimovic@158.193.103.243}"
REMOTE_DIR="${REMOTE_DIR:-kviz}"
SSH_KEY="${SSH_KEY:-}"
PORT_ON_SERVER="${QUIZ_PORT:-3000}"

SSH_OPTS=(-o StrictHostKeyChecking=accept-new)
[ -n "$SSH_KEY" ] && SSH_OPTS+=(-i "$SSH_KEY")
# Keď je server dostupný len zvnútra siete, dá sa naň skočiť cez stroj, ktorý
# zvonku dostupný je:  SSH_JUMP=login@brana.uniza.sk ./deploy.sh
[ -n "${SSH_JUMP:-}" ] && SSH_OPTS+=(-J "$SSH_JUMP")

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$here"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m!! %s\033[0m\n' "$*" >&2; exit 1; }

# Prázdny cieľový priečinok by nižšie znamenal mazanie domovského adresára.
case "$REMOTE_DIR" in
    ""|"."|"/"|"~"|*..*) die "REMOTE_DIR musí byť jednoduchý názov priečinka, napr. kviz." ;;
esac

command -v ssh >/dev/null || die "ssh sa nenašiel."
command -v tar >/dev/null || die "tar sa nenašiel."

say "Kontrolujem server $SERVER"
ssh "${SSH_OPTS[@]}" "$SERVER" 'echo ok' >/dev/null || die "Na server sa neviem pripojiť. Skontroluj SSH kľúč."

# Docker Compose v2 je súčasť dockera; staršie servery majú docker-compose.
COMPOSE=$(ssh "${SSH_OPTS[@]}" "$SERVER" '
    if docker compose version >/dev/null 2>&1; then echo "docker compose";
    elif command -v docker-compose >/dev/null 2>&1; then echo "docker-compose";
    else echo ""; fi' | tr -d '\r')

if [ -z "$COMPOSE" ]; then
    die "Na serveri nie je Docker Compose.
    Nainštaluj (Debian/Ubuntu):
      sudo apt update && sudo apt install -y docker.io docker-compose-v2
      sudo usermod -aG docker \$USER     # potom sa odhlás a prihlás
    Alebo pozri sekciu 'Bez Dockera' v README."
fi

if [ "$CHECK_ONLY" = "1" ]; then
    say "Kontrola servera (nič sa nemení)"
    ssh "${SSH_OPTS[@]}" "$SERVER" '
        line() { printf "   %-34s %s
" "$1" "$2"; }

        if docker ps >/dev/null 2>&1; then line "Docker bez sudo" "ano"
        else line "Docker bez sudo" "NIE - skus: sudo usermod -aG docker \$USER"; fi

        if docker pull -q alpine:latest >/dev/null 2>&1; then line "Server vidi na internet" "ano"
        else line "Server vidi na internet" "NIE - nestiahne sa image"; fi

        busy=$(ss -tlnH 2>/dev/null | awk "{print \$4}" | grep -Eo ":(80|443)$" | tr "
" " ")
        if [ -z "$busy" ]; then line "Porty 80 a 443" "volne"
        else line "Porty 80 a 443" "OBSADENE:$busy"; fi

        line "Volne miesto" "$(df -h . | awk "NR==2 {print \$4}")"
        line "Pamat" "$(free -h 2>/dev/null | awk "/Mem/ {print \$7\" volnej\"}")"

        if [ -d ~/kviz ]; then line "Priecinok ~/kviz" "uz existuje"
        else line "Priecinok ~/kviz" "este nie je (vytvori sa)"; fi

        if docker volume ls 2>/dev/null | grep -q quiz-data; then line "Databaza na serveri" "uz tam je"
        else line "Databaza na serveri" "este nie je"; fi
    '
    printf '
Ak je všetko v poriadku, spusti deploy bez --check.

'
    exit 0
fi


say "Balím projekt"
TAR_FILE="${TMPDIR:-/tmp}/kviz-deploy-$$.tar.gz"
SEED_FILE="${TMPDIR:-/tmp}/kviz-seed-$$.db"
trap 'rm -f "$TAR_FILE" "$SEED_FILE"' EXIT

# Posielame zdroják, obrázky a zálohy kvízov - nie priečinok data/: databáza
# a nahraté súbory žijú na serveri vo volume a prepísať ich by znamenalo prísť
# o odohrané hry.
tar --exclude='./node_modules' \
    --exclude='./.git' \
    --exclude='./.idea' \
    --exclude='./data' \
    --exclude='./*.db' \
    --exclude='./*.db-shm' \
    --exclude='./*.db-wal' \
    --exclude='./quiz-state.json' \
    --exclude='./.env' \
    -czf - . > "$TAR_FILE"

say "Posielam na server ($(du -h "$TAR_FILE" | cut -f1))"
ssh "${SSH_OPTS[@]}" "$SERVER" "mkdir -p ~/$REMOTE_DIR"
# Starý kód ide preč, .env a dáta zostávajú.
ssh "${SSH_OPTS[@]}" "$SERVER" "find ~/$REMOTE_DIR -mindepth 1 -maxdepth 1 ! -name '.env' -exec rm -rf {} +"
cat "$TAR_FILE" | ssh "${SSH_OPTS[@]}" "$SERVER" "tar -xzf - -C ~/$REMOTE_DIR"

# Hráči skenujú QR kód, takže appka musí poznať adresu, na ktorej ju vidia oni -
# nie tú, ktorú vidí sama zvnútra kontajnera.
SERVER_IP="${SERVER#*@}"

say "Pripravujem .env"
ENV_OUT=$(ssh "${SSH_OPTS[@]}" "$SERVER" "
    cd ~/$REMOTE_DIR
    if [ ! -f .env ]; then
        cp .env.example .env
        PASS=\$(head -c 18 /dev/urandom | base64 | tr -d '/+=' | head -c 20)
        sed -i \"s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=\$PASS|\" .env
        sed -i \"s|^QUIZ_PORT=.*|QUIZ_PORT=$PORT_ON_SERVER|\" .env
        sed -i \"s|^# PUBLIC_URL=.*|PUBLIC_URL=http://$SERVER_IP:$PORT_ON_SERVER|\" .env
        echo \"NOVE_HESLO=\$PASS\"
    else
        echo 'env-exists'
    fi" | tr -d '\r')

NEW_PASSWORD=""
case "$ENV_OUT" in
    NOVE_HESLO=*) NEW_PASSWORD="${ENV_OUT#NOVE_HESLO=}" ;;
esac

if [ "$WITH_DB" = "1" ]; then
    say "Pripravujem kópiu lokálnej databázy"
    command -v node >/dev/null || die "Na prenos databázy treba Node."

    EXPORT_OUT=$(node tools/export-db.js "$SEED_FILE") || die "Export databázy zlyhal."
    say "Posielam databázu (${EXPORT_OUT##*|} kvízov)"
    cat "$SEED_FILE" | ssh "${SSH_OPTS[@]}" "$SERVER" "cat > ~/$REMOTE_DIR/seed.db"

    ssh "${SSH_OPTS[@]}" "$SERVER" "
        set -e
        cd ~/$REMOTE_DIR

        # Volume podľa compose, nie podľa odhadu názvu.
        CID=\$($COMPOSE ps -q quiz 2>/dev/null || true)
        VOL=''
        if [ -n \"\$CID\" ]; then
            VOL=\$(docker inspect -f '{{range .Mounts}}{{if eq .Destination \"/data\"}}{{.Name}}{{end}}{{end}}' \"\$CID\")
        fi
        # Compose odvodzuje názov projektu z priečinka a dáva ho na malé písmená.
        [ -z \"\$VOL\" ] && VOL=\"\$(basename \$(pwd) | tr 'A-Z' 'a-z')_quiz-data\"

        EXISTS=\$(docker run --rm -v \"\$VOL\":/data alpine sh -c '[ -f /data/quiz.db ] && echo yes || echo no')
        if [ \"\$EXISTS\" = yes ] && [ '$FORCE_DB' != '1' ]; then
            echo 'db-exists'
            exit 0
        fi

        $COMPOSE stop quiz >/dev/null 2>&1 || true

        # Každý krok zvlášť, nech je vidieť, čo sa deje s dátami.
        docker run --rm -v \"\$VOL\":/data alpine sh -c 'cp -f /data/quiz.db /data/quiz.db.bak 2>/dev/null; true'
        docker run --rm -v \"\$VOL\":/data -v \"\$(pwd)\":/src alpine cp /src/seed.db /data/quiz.db
        docker run --rm -v \"\$VOL\":/data alpine rm -f /data/quiz.db-wal /data/quiz.db-shm
        docker run --rm -v \"\$VOL\":/data alpine mkdir -p /data/uploads
        docker run --rm -v \"\$VOL\":/data alpine chown -R 1000:1000 /data
        echo 'db-seeded'" | tr -d '\r' | while read -r line; do
            case "$line" in
                db-exists) printf '   \033[1;33mNa serveri už databáza je - nechávam ju. (--force-db ju prepíše)\033[0m\n' ;;
                db-seeded) printf '   databáza nahratá\n' ;;
            esac
        done
fi

if [ -n "$DOMAIN" ]; then
    case "$MODE" in
        tunnel)
            [ -n "$CF_TOKEN" ] || die "Chýba token: ./deploy.sh --cf-tunnel $DOMAIN --token <token>"
            say "Nastavujem Cloudflare tunel pre $DOMAIN"
            PROFILES="tunnel"; SITE_ADDRESS=""; SECURE="1"; BIND="127.0.0.1" ;;
        external)
            say "Nastavujem doménu $DOMAIN (proxy beží mimo nás)"
            PROFILES=""; SITE_ADDRESS=""; SECURE="1"; BIND="0.0.0.0" ;;
        http)
            say "Nastavujem doménu $DOMAIN (len http)"
            PROFILES="proxy"; SITE_ADDRESS="http://$DOMAIN"; SECURE="0"; BIND="0.0.0.0" ;;
        *)
            # Port appky necháme dostupný aj priamo: keby počas kvízu zlyhala
            # doména alebo certifikát, http://IP:3000 je záchranná cesta.
            say "Nastavujem doménu $DOMAIN (certifikát si vybaví Caddy)"
            PROFILES="proxy"; SITE_ADDRESS="$DOMAIN"; SECURE="1"; BIND="0.0.0.0" ;;
    esac

    ssh "${SSH_OPTS[@]}" "$SERVER" "
        cd ~/$REMOTE_DIR
        set_env() {
            if grep -q \"^\$1=\" .env; then
                sed -i \"s|^\$1=.*|\$1=\$2|\" .env
            else
                echo \"\$1=\$2\" >> .env
            fi
        }
        set_env COMPOSE_PROFILES '$PROFILES'
        set_env SITE_ADDRESS '$SITE_ADDRESS'
        set_env PUBLIC_URL '$DOMAIN_SCHEME://$DOMAIN'
        set_env TRUST_PROXY 1
        set_env SECURE_COOKIES $SECURE
        set_env QUIZ_BIND $BIND
        set_env CF_TUNNEL_TOKEN '$CF_TOKEN'"

    # Čo nepatrí k zvolenému režimu, nech tam nezostane bežať.
    [ "$PROFILES" != "proxy" ] && ssh "${SSH_OPTS[@]}" "$SERVER" "docker rm -f kviz-caddy >/dev/null 2>&1 || true"
    [ "$PROFILES" != "tunnel" ] && ssh "${SSH_OPTS[@]}" "$SERVER" "docker rm -f kviz-tunnel >/dev/null 2>&1 || true"
fi

say "Staviam image a štartujem (chvíľu to trvá)"
ssh "${SSH_OPTS[@]}" "$SERVER" "cd ~/$REMOTE_DIR && $COMPOSE up -d --build"

say "Čakám, kým appka odpovie"
ssh "${SSH_OPTS[@]}" "$SERVER" "
    check() {
        if command -v curl >/dev/null 2>&1; then
            curl -fsS \"http://127.0.0.1:$PORT_ON_SERVER/api/theme\" >/dev/null 2>&1
        elif command -v wget >/dev/null 2>&1; then
            wget -qO- \"http://127.0.0.1:$PORT_ON_SERVER/api/theme\" >/dev/null 2>&1
        else
            docker exec kviz wget -qO- http://127.0.0.1:3000/api/theme >/dev/null 2>&1
        fi
    }
    for i in \$(seq 1 30); do
        if check; then echo 'bezi'; exit 0; fi
        sleep 2
    done
    echo 'neodpoveda'
    cd ~/$REMOTE_DIR && $COMPOSE logs --tail 40
    exit 1"

IP="${SERVER#*@}"
if [ -n "$DOMAIN" ]; then
    BASE="$DOMAIN_SCHEME://$DOMAIN"
else
    BASE="http://$IP:$PORT_ON_SERVER"
fi

# Ozve sa doména aj zvonku? Certifikát aj DNS môžu ešte nabiehať, takže
# neúspech tu neznamená, že je niečo pokazené.
DOMAIN_OK=""
if [ -n "$DOMAIN" ] && command -v curl >/dev/null 2>&1; then
    say "Skúšam doménu zvonku"
    for i in $(seq 1 10); do
        if curl -fsS --max-time 8 "$BASE/api/theme" >/dev/null 2>&1; then
            DOMAIN_OK=1
            printf '   doména odpovedá\n'
            break
        fi
        sleep 6
    done
    if [ -z "$DOMAIN_OK" ]; then
        printf '   \033[1;33mdoména zatiaľ neodpovedá\033[0m - skontroluj:\n'
        printf '     - je zóna v Cloudflare už Active (prepnuté nameservery)?\n'
        printf '     - ukazujú DNS záznamy na %s?\n' "$IP"
        printf '     - logy: ssh %s "cd %s && %s logs --tail 50"\n' "$SERVER" "$REMOTE_DIR" "$COMPOSE"
    fi
fi

printf '\n\033[1;32mHotovo.\033[0m\n'
printf '  Hráči:     %s/\n' "$BASE"
printf '  Editor:    %s/admin\n' "$BASE"
printf '  Projektor: %s/host.html\n' "$BASE"

if [ -n "$DOMAIN" ] && [ "$MODE" != "tunnel" ]; then
    printf '\n  Záložná adresa (keby zlyhala doména): http://%s:%s/\n' "$IP" "$PORT_ON_SERVER"
fi

if [ "$WITH_DB" = "1" ]; then
    printf '\n  Databáza prišla z tohto počítača, takže platia tvoje pôvodné účty a heslá.\n'
elif [ -n "$NEW_PASSWORD" ]; then
    printf '\n  Prihlásenie: admin / \033[1;33m%s\033[0m\n' "$NEW_PASSWORD"
    printf '  (heslo je aj v ~/%s/.env na serveri, zmeň si ho v Editor → Účty)\n' "$REMOTE_DIR"
fi

if [ -z "$DOMAIN" ]; then
    printf '\n  Keď bude doména hotová: ./deploy.sh --domain kvizy-u-esport.online\n'
fi

printf '\n  Z domu sa sem bez prípravy nedostaneš - kým si na intraku, pozri\n'
printf '  sekciu "Prístup na server neskôr" v README.\n'
printf '\n  Logy:      ssh %s "cd %s && %s logs -f"\n' "$SERVER" "$REMOTE_DIR" "$COMPOSE"
printf '  Reštart:   ssh %s "cd %s && %s restart"\n\n' "$SERVER" "$REMOTE_DIR" "$COMPOSE"
