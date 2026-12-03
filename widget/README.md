# Widget de parrilla `<epg-grid>`

Parrilla canales × horas que se incrusta en cualquier web. Es un Web Component
en JavaScript puro (`epg-grid.js`): sin dependencias ni compilación. Funciona
igual en HTML plano, Angular, React o Vue, y con **cualquier backend** que
sirva el contrato de abajo. Sustituye al widget de iframe de GuíaTV
(`/embed/programacion`), que dependía de Angular y de la API interna de GuíaTV.

## Uso

```html
<script type="module" src="https://HOST/widget/v1/epg-grid.js"></script>
<epg-grid src="https://HOST/widget/v1/grid" country="ES" hours="6"
          channel-href="https://HOST/television/{id}"></epg-grid>
```

Por iframe (sin JavaScript en la página que lo incrusta):

```html
<iframe src="https://HOST/widget/v1/embed?country=ES&hours=6&theme=dark"
        width="100%" height="640" frameborder="0" loading="lazy"
        title="Parrilla de programación"></iframe>
```

Con datos propios, sin `src`:

```js
document.querySelector('epg-grid').data = { version: 1, window: {...}, channels: [...] };
```

| Atributo | Valor |
| --- | --- |
| `src` | URL que responde el contrato v1. Se le añaden `country`, `channels`, `category`, `hours`, `limit` y `page` |
| `country` | País ISO de dos letras |
| `channels` | Ids de canal separados por comas; se respeta el orden |
| `category` | Categoría del catálogo |
| `hours` | Ventana en horas, de 1 a 24 (6 por defecto) |
| `limit` | Canales por página, de 1 a 100 (30 por defecto). «Cargar más» pide la siguiente |
| `refresh` | Autorrefresco en segundos, mínimo 60 (300 por defecto; 0 lo desactiva) |
| `theme` | `light`, `dark` o `auto` (sigue al sistema) |
| `channel-href` | Plantilla del enlace del canal, con `{id}` |
| `time-zone` | Zona IANA para las horas (por defecto la del navegador) |
| `from` | Inicio de la ventana (ISO 8601); por defecto ahora |
| `lang` | Idioma del formato horario |

Eventos: `programme-select` (`detail: { channel, programme }`) y `epg-error`.
Estilo: `--epg-bg`, `--epg-surface`, `--epg-fg`, `--epg-muted`, `--epg-line`,
`--epg-accent`, `--epg-live`, `--epg-font`, `--epg-height`, `--ppm` (píxeles por minuto).

## API del widget (`/widget/v1`)

Pública, de solo lectura y con CORS abierto: está hecha para servirse a webs
de terceros. Va aparte de `/api/v1` para poder versionarse sola.

| Ruta | Respuesta |
| --- | --- |
| `GET /widget/v1/grid` | Contrato v1 |
| `GET /widget/v1/epg-grid.js` | El componente |
| `GET /widget/v1/embed` | Página lista para iframe; sus parámetros pasan al componente |

Parámetros de `grid`: `country`, `channels`, `category`, `from` (ISO 8601; por
defecto ahora), `hours`, `limit`, `page`. La ventana empieza en la hora en
punto de `from`. Solo aparecen canales con emisiones en la ventana.

## Contrato v1

```jsonc
{
  "version": 1,
  "window": { "start": "2026-12-03T17:00:00.000Z", "end": "2026-12-03T23:00:00.000Z" },
  "channels": [
    {
      "id": "la-1",              // lo que sustituye a {id} en channel-href
      "name": "La 1",
      "logo": "https://…" ,       // o null; solo se pintan URLs http(s)
      "country": "ES",           // o null
      "url": "/canales/la-1",    // opcional: página del canal; gana a channel-href
      "programmes": [
        { "title": "Telediario 2", "start": "…Z", "end": "…Z", "genre": "News",   // genre o null
          "url": "/programas/telediario" }                                         // opcional: la celda pasa a ser un enlace
      ]
    }
  ],
  "page": { "page": 1, "limit": 30, "hasMore": true },   // opcional
  "attribution": "Programación: …"                       // o null
}
```

Las URLs relativas (`logo`, `url`) se resuelven contra `src`. Cualquier backend (GuíaTV incluido) puede alimentar el widget sirviendo esta forma.
