# TDT-API-02 · Informe de verificación

## A. Veredicto

**PARTIAL.** El backend local sirve parrillas reales y el SDK consume el nuevo perfil GuíaTV. El perfil de producción requiere evidencia explícita del idioma, permisos de reproducción revisados y una guía autorizada. En la base medida hay **0 canales elegibles** con esos criterios. La prueba de integración sí recorrió el caso positivo con MongoDB, una fuente de prueba aprobada y autenticación de servicio.

| Área | Resultado |
| --- | --- |
| Ingeniería | Compilación, tipos, suites de backend, SDK y frontend, OpenAPI y prueba HTTP correctos |
| Ingesta EPG | Dos proveedores reproducidos con capturas reales en una base aislada. Queda pendiente una sincronización operativa autorizada |
| Calidad de datos | Hay emisiones reales para España y México. La ingesta histórica combina procedencias y puede contener emisiones duplicadas. La identidad de feed sigue pendiente |
| Filtros | Facetas dinámicas para mercados primarios y todos los mercados. La política primaria inicial cubre español e inglés. El catálogo general incluye etiquetas inferidas |
| GuíaTV | Endpoint, autenticación y SDK verificados. Adopción en el consumidor y catálogo autorizado pendientes |
| Derechos | El perfil exige autorización de reproducción revisada y una lista explícita de orígenes EPG aprobados. La licencia del código del recolector y el acceso al XMLTV público no acreditan redistribución de la programación |
| Integración | Rama local `feat/tdt-api02-global-epg` sobre `main` en `6206f8dd159a18a6f99766a8eea9f907abe2d02f`. Gates de publicación abiertos. Sin fusión ni despliegue |

Referencias de procedencia de proveedores. [Licencia de iptv-org/epg](https://github.com/iptv-org/epg/blob/master/LICENSE) · [Documentación de IPTV-EPG.org](https://iptv-epg.org/help)

## B. Catálogo medido

Medición local de MongoDB `tdt_platform` el **18 de noviembre de 2026**. Los recuentos de país e idioma corresponden a canales publicados que no fueron fusionados.

| Métrica | Resultado |
| --- | ---: |
| Canales almacenados | 10.460 |
| Canales publicados | 8.758 |
| Registros de variantes | 0 |
| Fuentes de reproducción almacenadas / publicadas | 12.505 / 11.614 |
| Fuentes seleccionables según la política general / con derecho revisado | 9.262 / 9.175 |
| Fuentes seleccionables con estado saludable en la evidencia local consultada | 0 |
| Vínculos EPG confirmados | 2.688 |
| Canales publicados con una fuente EPG asignada | 2.177 |
| Canales publicados con emisiones solapadas con el 18 / 19 de noviembre en Europe/Madrid | 1.698 / 1.664 |
| Emisiones almacenadas, incluidas filas históricas | 470.717 |
| Canales elegibles para GuíaTV / con EPG habilitada para GuíaTV | 0 / 0 |

Las variantes vacías no permiten deducir un número de feeds. La selección de un stream por política no acredita salud reciente. Las dos cifras de cobertura diaria se calcularon por intersección con el día de Madrid y no representan un día distinto por zona de cada canal.

### Canales por etiqueta de idioma

| Código | Canales | Código | Canales | Código | Canales | Código | Canales |
| --- | ---: | --- | ---: | --- | ---: | --- | ---: |
| und | 3483 | es | 1225 | en | 1173 | ru | 445 |
| pt | 302 | it | 254 | de | 212 | fr | 174 |
| nl | 150 | pl | 142 | ro | 134 | uk | 134 |
| tr | 126 | multi | 118 | hu | 114 | da | 70 |
| el | 66 | sk | 63 | sv | 61 | cs | 57 |
| ko | 48 | no | 44 | he | 32 | sr | 30 |
| fi | 22 | hr | 21 | sl | 17 | lt | 15 |
| lv | 13 | ja | 9 | is | 3 | ca | 1 |

### Canales por país

| Código | Canales | Código | Canales | Código | Canales | Código | Canales |
| --- | ---: | --- | ---: | --- | ---: | --- | ---: |
| US | 1088 | IN | 563 | INT | 555 | RU | 445 |
| ES | 408 | BR | 269 | IT | 254 | DO | 205 |
| DE | 182 | FR | 174 | MX | 174 | AR | 155 |
| CL | 152 | NL | 150 | CA | 144 | PL | 142 |
| PE | 138 | RO | 134 | UA | 134 | ID | 130 |
| IR | 126 | TR | 126 | CN | 124 | CO | 116 |
| HU | 114 | PK | 89 | EC | 74 | VE | 73 |
| HN | 71 | DK | 70 | GR | 66 | VN | 65 |
| PY | 64 | CR | 63 | SK | 63 | SE | 61 |
| GT | 60 | BO | 59 | CZ | 57 | BG | 54 |
| TH | 54 | KR | 48 | AU | 47 | NO | 44 |
| IQ | 43 | KZ | 43 | NG | 40 | SV | 38 |
| KE | 37 | SA | 37 | BE | 36 | PT | 33 |
| IL | 32 | CH | 31 | AT | 30 | LB | 30 |
| NZ | 30 | RS | 30 | UZ | 24 | BD | 23 |
| KH | 23 | AE | 22 | AL | 22 | FI | 22 |
| SG | 22 | HR | 21 | PA | 21 | GE | 20 |
| MK | 19 | ZA | 19 | AZ | 18 | BA | 18 |
| EE | 18 | EG | 18 | TW | 18 | CI | 17 |
| HK | 17 | PS | 17 | SI | 17 | UG | 17 |
| LK | 16 | CD | 15 | CM | 15 | CY | 15 |
| HT | 15 | LT | 15 | MD | 15 | AF | 14 |
| BY | 14 | LV | 13 | AW | 11 | BJ | 11 |
| JO | 11 | KG | 11 | LU | 11 | SO | 11 |
| GH | 10 | QA | 10 | SN | 10 | TG | 10 |
| AM | 9 | JP | 9 | NP | 9 | PH | 9 |
| SY | 9 | UY | 9 | DZ | 8 | IE | 8 |
| JM | 8 | KW | 8 | XK | 8 | MA | 7 |
| RW | 7 | TT | 7 | ME | 6 | MT | 6 |
| TZ | 6 | BF | 5 | MY | 5 | MZ | 5 |
| ET | 4 | GY | 4 | LY | 4 | AO | 3 |
| BS | 3 | CU | 3 | IS | 3 | MC | 3 |
| ML | 3 | OM | 3 | SD | 3 | TN | 3 |
| AG | 2 | BH | 2 | BI | 2 | BZ | 2 |
| AD | 1 | BB | 1 | ZW | 1 |  |  |

`INT` es el agregado internacional histórico del catálogo. No había filas publicadas bajo `GB` en la base medida.

## C. Cobertura e ingesta

Se usaron capturas locales reales del día de la auditoría. Cada captura se comprimió y descomprimió con límite de 32 MiB para la prueba. Se analizaron los XMLTV, se cruzaron con tres canales por captura mediante el identificador existente y se guardaron los resultados mediante `EpgService.upsertChannelGuide` en una base temporal con índice único. La base temporal se retiró tras verificarla. La captura española mayor tenía 26,8 MB descomprimidos. El máximo RSS observado entre las muestras fue 294 MiB.

| Proveedor | País | Emisiones analizadas | Rechazadas al analizar | Escritas | Añadidas en la repetición |
| --- | --- | ---: | ---: | ---: | ---: |
| iptv-epg.org | ES | 37.893 | 40 | 327 | 0 |
| iptv-epg.org | MX | 21.295 | 7 | 424 | 0 |
| open-epg.com | ES | 25.420 | 0 | 204 | 0 |
| open-epg.com | MX | 17.587 | 0 | 194 | 0 |

Se verificaron **1.149 filas persistidas y 162 marcadas como duplicadas**. Esta prueba no certifica la descarga remota programada de archivos gzip ni la redistribución al consumidor.

| Registro operativo | Última sincronización registrada (UTC) | Resultado y límites |
| --- | --- | --- |
| Guía global combinada | 2026-11-18 13:40:17 | 174.760 reportadas en la ejecución. 467.950 filas acumuladas. El agregado no permite atribuir una cifra independiente a IPTV-EPG.org, Open-EPG, EPGShare01 y Gatotv |
| Open-EPG + EPGShare01 | 2026-11-18 13:15:42 | 66.912 reportadas en la ejecución. No quedaron filas activas bajo el identificador propio |
| Gatotv con género | 2026-11-18 13:15:07 | 10.949 reportadas en la ejecución. Etiqueta agregada, sin aprobación específica para GuíaTV |
| Gatotv vía iptv-org | 2026-11-18 14:42:30 | El último registro indica éxito con 0 nuevas. Se conservan 2.088 filas históricas |
| Instantánea de referencia | 2026-11-15 22:32:03 | 11.123 reportadas. Se conservan 679 filas históricas |
| Demostración sintética | 2026-11-17 21:09:41 | Retirada y excluida del perfil |
| Redacción | Sin ejecución | Registro editorial, sin emisiones almacenadas |

Las horas proceden del registro del almacén. La repetición aislada no alteró esos registros ni la aprobación de los proveedores.

## D. Peticiones verificadas

Peticiones HTTP contra una instancia local con el almacén real y trabajos automáticos desactivados. Los ejemplos de programación general representan lo registrado en el EPG.

| Petición bajo `/api/v1` | Respuesta observada |
| --- | --- |
| `GET /channels?language=es&pageSize=2` | 200, total 1.225. Primera página `plus-24` y `plus-tdp` |
| `GET /countries?language=es&marketScope=primary` | 200. ES 408, MX 174, AR 155 |
| `GET /countries?language=en&marketScope=primary` | 200. US 1.088, AU 47, NZ 30, IE 8 |
| `GET /channels/la-1/epg?date=2026-11-18` | 200, 39 emisiones. La cena de los idiotas, 23:25–23:55 UTC del día anterior |
| `GET /channels/adn-40/epg?date=2026-11-18&timezone=America%2FMexico_City` | 200, 71 emisiones. Día a partir de 06:00 UTC. Primera emisión, Himno nacional |
| `GET /epg/now?country=ES&limit=3` | 200. Canal 33 registraba Gent que ve i bah de 21:16 a 22:00 UTC a las 21:56 UTC |
| `GET /integration/guiatv/spanish-online?country=ES&date=today` | 401 sin credencial. El cliente tipado autenticado recibió 200 con `total: 0`, `data: []` |

La prueba positiva de GuíaTV valida en la misma ruta permisos, país, idioma regional, paginación, autenticación, ventana diaria y contrato de respuesta con datos controlados. GuíaTV tenía cambios y eliminaciones locales preexistentes. Se inspeccionaron sus puntos de integración en `HEAD` y se entregó el adaptador del SDK sin editar el checkout del consumidor.

## E. Evidencia de ingeniería

- Las rutas y contratos publicados conservan el exportador GuíaTV general y añaden un perfil específico con EPG por lote, procedencia y autorización opcional de servicio. El filtro general por idioma y las facetas comparten el tratamiento de subetiquetas BCP-47.
- La prueba real detectó un 500 con emisiones mexicanas de identificador histórico. La API conserva esos identificadores como cadenas opacas y normaliza la salida de los registros BSON sin reescribirlos.
- La parrilla diaria ahora respeta los dos límites de la fecha local e incluye programas que atraviesan medianoche. Hay pruebas HTTP de los días de 23 y 25 horas.
- La revisión independiente detectó inferencias de idioma, procedencia agregada, reconciliación, discrepancias de facetas y atribución. El perfil exige evidencia explícita, restringe la parrilla a la fuente aprobada asignada y publica sus datos de atribución. La reconciliación histórica de las fuentes agregadas permanece pendiente.
- La compatibilidad de datos se resolvió sin una nueva migración. Se conserva la secuencia 001–009 y el registro de confirmaciones editoriales se escribe al actualizar el idioma.
- Pasaron 904 pruebas de backend, 24 del SDK y 383 del frontend. Pasaron compilación y comprobación de tipos. Se regeneró OpenAPI con 47 rutas y 44 esquemas.
- Tras acotar la búsqueda de canales con EPG por los filtros de país, categoría o slug, se midieron 100 peticiones con concurrencia 4 y 0 errores sobre el almacén de 470.717 emisiones. El p95 de la mezcla fue **373 ms**. El p95 de la parrilla de La 1 fue 84 ms y el de `/epg/now?country=ES&limit=20` fue 386 ms. Esta prueba local cubre esa mezcla de lecturas y es independiente del resultado de una prueba de carga de producción.
- Guía de consumo en [GUIATV-INTEGRATION.md](../GUIATV-INTEGRATION.md) y contrato en [openapi.json](../../openapi/openapi.json). El repositorio carece de workflows de CI en el checkout verificado. No se hizo push, fusión ni despliegue.

## F. Próximo hito

Para cerrar la entrega de GuíaTV, registrar en un solo mercado un conjunto pequeño de idiomas confirmados, permisos revisados y un XMLTV con derechos de uso documentados. Validar sus feeds diferenciados, sincronización e integración en un checkout limpio de GuíaTV.

Con esa base, el siguiente hito de descubrimiento puede separar el programa de cada emisión y publicar consultas para películas, series, deportes y documentales por tipo, género, idioma del feed, país y ventana real de transmisión. El idioma del audio debe seguir siendo desconocido cuando el proveedor no lo declare.
