# Feeds y programación canónica

La plataforma asigna un feed principal a cada canal. Su ID coincide con el ID del canal para mantener una referencia estable. Un feed regional tiene su propio ID, país, idiomas, zona horaria, fuentes de reproducción y mapeo XMLTV.

## Consultar la API

Las rutas se publican bajo `/api/v1`.

| Consulta | Resultado |
| --- | --- |
| `GET /feeds?country=MX&language=es&marketScope=primary&playbackStatus=available&epgStatus=fresh` | Feeds elegibles, paginación y facetas calculadas con los mismos filtros |
| `GET /feeds?channelId=<id>&date=tomorrow` | Feeds del canal y cobertura del día siguiente |
| `GET /feeds/<id>/schedule?date=2026-11-19&timezone=America%2FMexico_City` | Parrilla por día local, sus límites UTC y los datos de atribución de la fuente |
| `GET /feeds/<id>/playback` | Descriptor del feed sujeto a la política de reproducción |
| `GET /programmes?window=now&country=ES&language=es&type=movie` | Emisiones vigentes con programación fresca |
| `GET /programmes?window=day&date=tomorrow&timezone=Europe%2FMadrid&type=sports` | Emisiones que solapan el día en la zona indicada |
| `GET /programme-types` | Taxonomía del filtro `type` |

Los filtros de catálogo admiten además `region`, `category`, `q`, `sort`, `page` y `pageSize`. En catálogo y programación, `country` se refiere al territorio del feed y `originCountry` al país de origen del canal. En programación, `q` busca por título sin distinguir acentos y `genre` compara la categoría original de la fuente. `type` se deriva de esa categoría y puede ser `unknown`. `language` filtra el idioma del feed.

`playbackStatus=available` indica que la política ofrece una fuente seleccionable. La programación devuelve `not-mapped` si falta mapeo, `blocked` si falta un permiso vigente, `empty` si la fuente vigente carece de cobertura para la ventana, `fresh` si la cobertura se confirmó en las últimas 24 horas y `stale` si es anterior. Las programaciones obsoletas conservan su parrilla histórica con `onNow` y `upNext` nulos. Si hay dos emisiones simultáneas incompatibles, `onNow` queda vacío.

## Dar de alta una fuente

1. Ejecutar `npm run build` y `npm run migrate` con la configuración de la base de datos de destino. MongoDB debe funcionar como replica set. La migración 010 crea los índices y materializa los feeds principales. Las guías previamente almacenadas permanecen disponibles en sus rutas existentes.
2. Como administrador, enviar `POST /api/v1/admin/epg/sources` con la URL HTTPS final del XMLTV o XMLTV gzip, `name`, `timezone`, `licence`, `attribution`, `evidenceUrl` y, cuando corresponda, `expiresAt`. La evidencia debe respaldar la redistribución del contenido. `fetchIntervalMinutes` admite entre 15 y 1440.
3. Enviar `POST /api/v1/admin/epg/feeds` con `channelId`, `key`, `name`, `country`, `languages`, `timezone`, `active` y `guide: { sourceId, externalId }`. Usar `key: "default"` para el principal. El mapeo genera un error 409 si otro feed ya usa ese identificador de la misma fuente.
4. Opcionalmente, asociar una fuente de reproducción del mismo canal con `POST /api/v1/admin/epg/feeds/<id>/playback` y `{ "sourceId": "…" }`.
5. Ejecutar `POST /api/v1/admin/epg/ingest` con `sourceId` para una comprobación inmediata, o activar el trabajo periódico mediante `JOBS_ENABLED=true`. Consultar `GET /api/v1/admin/epg/sources` y `GET /api/v1/admin/epg/ingestion-runs` para seguir las ejecuciones.

El recolector usa validadores HTTP y limita el tamaño de descarga y descompresión a 32 MiB. Las actualizaciones se guardan por feed en transacciones, con claves estables para repetir la ingesta. Las respuestas vacías, errores del proveedor y fallos de descarga conservan la última parrilla. Las fuentes canónicas se reintentan con espera. `POST /api/v1/admin/epg/sources/<id>/retire` retira el permiso y las emisiones dejan de estar disponibles en las consultas canónicas.

## Verificación local

La prueba de integración ejecuta un servidor XMLTV gzip controlado y el trabajo programado sobre un replica set MongoDB. Cubre filtros combinados, feeds regionales, reproducción, emisión actual y siguiente, repetición con HTTP 304, parrilla obsoleta, errores del proveedor y retirada del permiso.

En una copia del catálogo local, la migración 010 materializó 8.758 feeds principales con sus IDs originales. Una segunda ejecución mantuvo ese total. La consulta HTTP sobre el catálogo devolvió 174 feeds de México en el filtro de mercados primarios del español y 237 de España con reproducción seleccionable. La consulta de emisiones actuales canónicas devolvió cero resultados porque esa base carece de un proveedor autorizado y mapeado para estas rutas.
