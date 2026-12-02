# Pruebas de dinero del POS (backend/tests/dinero).
#
# Corren en un contenedor aparte del backend, contra una base propia (posdb_test) que se borra y
# se vuelve a crear en cada corrida: nunca tocan posdb ni las demos. Usa el código del disco tal
# como está, sin reconstruir la imagen.
#
#   .\pruebas.ps1                  todas
#   .\pruebas.ps1 cobros           solo los archivos cuyo nombre contiene "cobros"
#   .\pruebas.ps1 -Rapido          reutiliza la base de la corrida anterior
#   $env:SEMILLA=1234; .\pruebas.ps1   repite los mismos casos al azar
param(
  [string]$Filtro = "",
  [switch]$Rapido
)

$raiz = $PSScriptRoot
$sinPreparar = if ($Rapido) { "1" } else { "0" }

docker compose -f "$raiz/docker-compose.yml" run --rm --no-deps `
  -e DB_NAME=posdb_test -e NODE_ENV=test -e LOG_LEVEL=error -e SSE_ENABLED=false `
  -e FILTRO=$Filtro -e SIN_PREPARAR=$sinPreparar -e SEMILLA=$env:SEMILLA `
  -v "$raiz/backend/src:/app/src" `
  -v "$raiz/backend/tests:/app/tests" `
  -v "$raiz/frontend/src:/frontend/src:ro" `
  backend node tests/correr.js

exit $LASTEXITCODE
