#!/usr/bin/env bash
# Publica el proyecto en un repositorio nuevo de GitHub.
#
# Uso:
#   GITHUB_TOKEN=ghp_xxxxxxxx ./publish.sh                    # crea blast-network-core
#   GITHUB_TOKEN=ghp_xxxxxxxx ./publish.sh mi-repo            # otro nombre
#   GITHUB_TOKEN=ghp_xxxxxxxx ./publish.sh mi-repo private    # privado
#
# El token debe ser un PAT clásico con scope `repo` (empieza por ghp_) o un
# fine-grained con Contents: Read and write + Administration: Read and write.
# Los tokens ghu_ (GitHub App) no sirven: no pueden crear repos ni escribir.

set -euo pipefail

REPO="${1:-blast-network-core}"
VISIBILITY="${2:-public}"
OWNER="${GITHUB_OWNER:-Eliecer221}"
BRANCH="nucleo-p2p-rpc-evm"
API="https://api.github.com"

if [ -z "${GITHUB_TOKEN:-}" ]; then
    echo "Falta GITHUB_TOKEN. Ejemplo: GITHUB_TOKEN=ghp_xxx ./publish.sh" >&2
    exit 1
fi

case "$GITHUB_TOKEN" in
    ghu_*)
        echo "Ese token es de GitHub App (ghu_) y no puede crear repos ni escribir." >&2
        echo "Necesitas un PAT clásico (ghp_) con scope repo." >&2
        exit 1
        ;;
esac

echo "→ Comprobando el token…"
LOGIN=$(curl -s -H "Authorization: Bearer $GITHUB_TOKEN" "$API/user" | sed -n 's/.*"login": *"\([^"]*\)".*/\1/p')
if [ -z "$LOGIN" ]; then
    echo "El token no autentica contra la API de GitHub." >&2
    exit 1
fi
echo "  autenticado como $LOGIN"

PRIVATE=false
[ "$VISIBILITY" = "private" ] && PRIVATE=true

echo "→ Creando $OWNER/$REPO…"
CODE=$(curl -s -o /tmp/publish-repo.json -w '%{http_code}' -X POST \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    "$API/user/repos" \
    -d "{\"name\":\"$REPO\",\"private\":$PRIVATE,\"description\":\"Cadena BLAST: consenso PoW con emision perpetua, red P2P y RPC compatible con MetaMask\"}")

case "$CODE" in
    201) echo "  repositorio creado" ;;
    422) echo "  ya existía, sigo con el push" ;;
    *)
        echo "  la API respondió $CODE:" >&2
        head -c 300 /tmp/publish-repo.json >&2
        echo >&2
        exit 1
        ;;
esac

echo "→ Subiendo la rama $BRANCH a main…"
git push "https://x-access-token:${GITHUB_TOKEN}@github.com/${OWNER}/${REPO}.git" "$BRANCH:main"

echo "→ Configurando el repositorio…"
curl -s -X PATCH \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    "$API/repos/$OWNER/$REPO" \
    -d '{"has_issues":true,"has_wiki":false,"has_projects":false,"allow_squash_merge":true,"allow_merge_commit":true,"delete_branch_on_merge":true}' > /dev/null

curl -s -X PUT \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    "$API/repos/$OWNER/$REPO/topics" \
    -d '{"names":["blockchain","nodejs","proof-of-work","p2p","rpc","metamask","ethereum","cryptocurrency"]}' > /dev/null

echo
echo "Listo: https://github.com/$OWNER/$REPO"
echo "El CI de GitHub Actions se dispara solo en el primer push."
