#!/usr/bin/env bash
# Copia cifrada de la base de datos. Falla (y avisa) si algo no va bien: nunca deja una copia a medias.
#   SUPABASE_DB_URL_PROD          conexión "Session pooler" (puerto 5432) con la contraseña incluida
#   BACKUP_ENCRYPTION_PASSPHRASE  clave de cifrado, 20 caracteres o más
# Uso: scripts/backup-db.sh [carpeta de salida]
# No incluye los archivos de Storage (fotos y portadas), solo sus registros.
set -euo pipefail
umask 077

fail() { echo "::error::$1" >&2; exit 1; }

DB_URL="${SUPABASE_DB_URL_PROD:-}"
PASSPHRASE="${BACKUP_ENCRYPTION_PASSPHRASE:-}"
OUT_DIR="${1:-.}"
# La versión principal debe ser igual o mayor que la del servidor (producción: 17)
PG_IMAGE="${PG_IMAGE:-postgres:17-alpine}"

[ -n "$DB_URL" ] || fail "Falta el secreto SUPABASE_DB_URL_PROD: no se ha hecho ninguna copia."
[ -n "$PASSPHRASE" ] || fail "Falta el secreto BACKUP_ENCRYPTION_PASSPHRASE: no se ha hecho ninguna copia."
# El repositorio es público y cualquiera puede descargar la copia: la clave es lo único que la protege
[ "${#PASSPHRASE}" -ge 20 ] || fail "BACKUP_ENCRYPTION_PASSPHRASE es demasiado corta: usa 20 caracteres o más."
case "$DB_URL" in
  *@db.*.supabase.co*) fail "SUPABASE_DB_URL_PROD usa la conexión directa, que no funciona desde GitHub (solo IPv6). Usa la de Session pooler." ;;
  *:6543/*) fail "SUPABASE_DB_URL_PROD usa el Transaction pooler (puerto 6543). Usa la de Session pooler (puerto 5432)." ;;
esac

# Los errores de pg_dump pueden incluir trozos de una dirección mal escrita, contraseña incluida, y los
# registros de Actions son públicos: se comprueba el formato antes de usarla, sin mostrar nunca el valor.
PCT='%[0-9A-Fa-f]{2}'
URL_RE="^postgres(ql)?://([A-Za-z0-9._-]|$PCT)+:([A-Za-z0-9._~!\$&'()*+,;=-]|$PCT)+@[A-Za-z0-9.-]+:[0-9]+/[A-Za-z0-9_]+(\\?[A-Za-z0-9_=&.-]*)?\$"
[[ "$DB_URL" != *"["* && "$DB_URL" != *"]"* ]] || fail "SUPABASE_DB_URL_PROD contiene corchetes: quita también los [ ] que rodean la contraseña."
[[ "$DB_URL" =~ $URL_RE ]] || fail "SUPABASE_DB_URL_PROD no tiene un formato válido: la contraseña tiene símbolos sin codificar o hay espacios. Lo más fácil es usar una contraseña solo con letras y números."
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  USERINFO="${DB_URL#*://}"; USERINFO="${USERINFO%%@*}"
  echo "::add-mask::${USERINFO#*:}"
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT_DIR"

# La conexión va por variable de entorno para que la contraseña no aparezca en la lista de procesos
export DB_URL
docker run --rm --network host -e DB_URL "$PG_IMAGE" sh -c \
  'exec pg_dump "$DB_URL" --no-password --format=custom --no-owner -n public -n auth -n storage -n supabase_migrations' \
  > "$WORK/db.dump" || fail "pg_dump ha fallado: revisa SUPABASE_DB_URL_PROD y su contraseña."

# Una copia sin estas tablas no sirve para recuperar la app
docker run --rm -i "$PG_IMAGE" pg_restore --list < "$WORK/db.dump" > "$WORK/list" || fail "La copia no se puede leer."
for table in "auth users" "public profiles" "public buckets" "public albums"; do
  grep -q "TABLE DATA $table " "$WORK/list" || fail "La copia no contiene la tabla $table."
done

FILE="$OUT_DIR/backup_$(date -u +%Y%m%d_%H%M%S).dump.gpg"
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 \
  --s2k-digest-algo SHA512 --s2k-count 65011712 --output "$WORK/db.gpg" "$WORK/db.dump" 3<<<"$PASSPHRASE"
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$WORK/db.gpg" 3<<<"$PASSPHRASE" 2>/dev/null \
  | cmp -s - "$WORK/db.dump" || fail "La copia cifrada no se puede descifrar."
mv "$WORK/db.gpg" "$FILE"

echo "Copia correcta: $(basename "$FILE") ($(du -h "$FILE" | cut -f1), $(grep -c 'TABLE DATA' "$WORK/list") tablas)"
